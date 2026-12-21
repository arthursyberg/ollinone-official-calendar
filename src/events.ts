import { and, eq, gt, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { declineAwayGuests, declineInvitationsWhileAway, EVENT_KINDS, type EventKind } from "./away.ts";
import { eventAccess, isUuid, type Calendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { eventExceptions, events, users } from "./db/schema.ts";
import {
  addGuests,
  copyGuestsToSplit,
  hasGuests,
  DEFAULT_GUEST_PERMISSIONS,
  findUser,
  guestRow,
  guestsFor,
  invitationsOf,
  levelOf,
  organizerOf,
  parseGuestPermissions,
  permissionColumns,
  permissionsOf,
  type EventLevel,
  type Guest,
  type GuestPermissions,
  type GuestRow,
  type Invitation,
} from "./guests.ts";
import type { BookingPages } from "./booking-pages.ts";
import type { EmailGuest, OutsideGuests } from "./outside-guests.ts";
import { expandOccurrences, isStartOf, type EventException, type Occurrence, type OccurrenceFields, type OccurrenceRange } from "./occurrences.ts";
import { formatRule, parseRule } from "./recurrence.ts";
import { copyReminders } from "./reminders.ts";
import {
  cancelOccurrence,
  editOccurrence,
  editSeries,
  occurrenceAt,
  splitSeries,
  type Changes,
  type Master,
  type Stored,
} from "./series.ts";
import { guestsToTell, type InvitationNotifier } from "./invitation-notifications.ts";
import type { User } from "./sessions.ts";
import { canonicalTimeZone, DAY_MS, parseDate, parseInstant } from "./time.ts";
import { MAX_EMAIL_GUESTS, normalizeEmail } from "./outside-guests.ts";

/**
 * Events: creating, reading, editing and deleting them, and the
 * occurrences in a range. Access goes through `Calendars.access`; a
 * calendar or event the User can't see is "not found".
 *
 * A repeating event is stored as one series (an RRULE and its exceptions).
 * One of its occurrences is named by the event and the occurrence's
 * original start (`OccurrenceTarget`), and an edit or delete of it says
 * whether it means that occurrence, it and the following ones, or all
 * (see `src/series.ts`).
 */
export interface Events {
  /**
   * "forbidden" if the User sees the calendar but may not add to it,
   * "unknown-user" if a guest's username is one Calendar has never seen.
   */
  create(user: User, input: NewEvent): Promise<Event | "not-found" | "forbidden" | "unknown-user">;
  /** Null unless the User may read the event's (or that occurrence's) details. */
  get(user: User, id: string, occurrence?: Date): Promise<Event | null>;
  /**
   * Applies `changes`; "invalid" if the result would end before it starts,
   * "forbidden" if the User may only read it (a guest may change it when
   * the organizer allows, but not move it or change the guest
   * permissions). With a target it returns the
   * changed occurrence ("this"), the new series ("following") or the
   * series ("all").
   */
  update(user: User, id: string, changes: EventChanges, target?: OccurrenceTarget): Promise<Event | "not-found" | "forbidden" | "invalid">;
  /**
   * A new event copying every field of the event (a repeating one's rule
   * and exceptions too), in the same calendar (which the User must be able
   * to edit).
   */
  duplicate(user: User, id: string): Promise<Event | "not-found" | "forbidden" | "unknown-user">;
  remove(user: User, id: string, target?: OccurrenceTarget): Promise<"deleted" | "not-found" | "forbidden">;
  /** What the User may see in the range; events they may only see as busy come as busy blocks (see `busyBlock`). */
  occurrences(user: User, range: OccurrenceRange): Promise<Occurrence[]>;
}

export const SHOW_AS = ["busy", "free"] as const;
export const VISIBILITIES = ["default", "public", "private"] as const;
export const SCOPES = ["this", "following", "all"] as const;

export interface Event extends Master {
  /** Who created it; null once that User is erased ("deleted user"). */
  createdBy: { sub: string; username: string } | null;
  /** Set when this is one occurrence of a repeating event: the start its rule gave it. */
  originalStart?: Date;
  /** A whole repeating event's cancelled and changed occurrences (absent on one occurrence). */
  exceptions?: EventException[];
  /** The owner of the event's calendar; null for "deleted user". */
  organizer: { sub: string; username: string } | null;
  guestPermissions: GuestPermissions;
  /** The guests the User may see (see `guestsFor`). */
  guests: Guest[];
  /** Set when the User is a guest: their answer. */
  invitation?: Invitation;
  /** Guests outside the Hub (by email), as the User may see them (see `OutsideGuests.listFor`). */
  emailGuests: EmailGuest[];
}

/** One occurrence of a repeating event, and which occurrences an edit means. */
export interface OccurrenceTarget {
  occurrence: Date;
  scope: (typeof SCOPES)[number];
}

/** A new event; without `calendarId` it goes to the User's default calendar. */
export interface NewEvent
  extends Omit<Event, "id" | "calendarId" | "createdBy" | "originalStart" | "exceptions" | "organizer" | "guestPermissions" | "guests" | "invitation" | "emailGuests"> {
  /** A repeating event's exceptions (putting a deleted series back). */
  exceptions?: EventException[];
  calendarId?: string;
  guestPermissions?: Partial<GuestPermissions>;
  /** Usernames to invite (unanswered). */
  guests?: string[];
  /** Email addresses of guests outside the Hub to invite (ignored when mail is off). */
  emailGuests?: string[];
}

/** Changes to an event (see `Changes` in `src/series.ts`), and to what its guests may do. */
export type EventChanges = Changes & { guestPermissions?: Partial<GuestPermissions> };

const MAX = { title: 1000, location: 1000, description: 20_000, declineMessage: 2000 };

type Parsed<T> = { ok: true; value: T } | { ok: false };

/** Reads the fields an edit may set from a JSON body; unknown fields are ignored. */
export function parseEventChanges(body: unknown): Parsed<EventChanges> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false };
  const b = body as Record<string, unknown>;
  const changes: EventChanges = {};
  for (const field of ["title", "location", "description"] as const) {
    if (b[field] === undefined) continue;
    const value = b[field];
    if (typeof value !== "string" || value.length > MAX[field]) return { ok: false };
    changes[field] = value;
  }
  if (b.allDay !== undefined) {
    if (typeof b.allDay !== "boolean") return { ok: false };
    changes.allDay = b.allDay;
  }
  for (const field of ["start", "end"] as const) {
    if (b[field] === undefined) continue;
    const date = parseDate(b[field]);
    const time = date ?? parseInstant(b[field]);
    if (!time) return { ok: false };
    changes[field] = time;
    changes.dates = { ...changes.dates, [field]: date !== null };
  }
  for (const field of ["timeZone", "endTimeZone"] as const) {
    if (b[field] === undefined) continue;
    const zone = canonicalTimeZone(b[field]);
    if (!zone) return { ok: false };
    changes[field] = zone;
  }
  // A new zone without an end zone moves both ends to it.
  if (changes.timeZone && !changes.endTimeZone) changes.endTimeZone = changes.timeZone;
  if (b.showAs !== undefined) {
    if (!SHOW_AS.includes(b.showAs as never)) return { ok: false };
    changes.showAs = b.showAs as Event["showAs"];
  }
  if (b.visibility !== undefined) {
    if (!VISIBILITIES.includes(b.visibility as never)) return { ok: false };
    changes.visibility = b.visibility as Event["visibility"];
  }
  if (b.kind !== undefined) {
    if (!EVENT_KINDS.includes(b.kind as never)) return { ok: false };
    changes.kind = b.kind as EventKind;
  }
  if (b.declineMessage !== undefined) {
    if (typeof b.declineMessage !== "string" || b.declineMessage.length > MAX.declineMessage) return { ok: false };
    changes.declineMessage = b.declineMessage;
  }
  if (b.silenceNotifications !== undefined) {
    if (typeof b.silenceNotifications !== "boolean") return { ok: false };
    changes.silenceNotifications = b.silenceNotifications;
  }
  if (b.rrule !== undefined) {
    const rule = b.rrule === null ? null : parseRule(b.rrule);
    if (b.rrule !== null && !rule) return { ok: false };
    changes.rrule = rule && formatRule(rule);
  }
  if (b.calendarId !== undefined) {
    if (typeof b.calendarId !== "string") return { ok: false };
    changes.calendarId = b.calendarId;
  }
  if (b.exceptions !== undefined) {
    const exceptions = parseExceptions(b.exceptions);
    if (!exceptions) return { ok: false };
    changes.exceptions = exceptions;
  }
  if (b.guestPermissions !== undefined) {
    const permissions = parseGuestPermissions(b.guestPermissions);
    if (!permissions) return { ok: false };
    changes.guestPermissions = permissions;
  }
  return { ok: true, value: changes };
}

const MAX_EXCEPTIONS = 1000;

/** A series' exceptions as `GET /api/events/:id` gives them; null if malformed. */
function parseExceptions(value: unknown): EventException[] | null {
  if (!Array.isArray(value) || value.length > MAX_EXCEPTIONS) return null;
  const out: EventException[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const { originalStart, cancelled, changes } = item as Record<string, unknown>;
    const at = parseInstant(originalStart) ?? parseDate(originalStart);
    if (!at || typeof cancelled !== "boolean") return null;
    const parsed = parseEventChanges(changes ?? {});
    if (!parsed.ok) return null;
    const { dates: _dates, rrule: _rrule, calendarId: _calendarId, exceptions: _exceptions, guestPermissions: _permissions, ...fields } = parsed.value;
    out.push({ originalStart: at, cancelled, changes: fields });
  }
  return out;
}

/**
 * Reads a new event from a JSON body: `start`, `end` and `timeZone` are
 * required; with `allDay: true` the times are dates, the end exclusive.
 */
export function parseNewEvent(body: unknown): Parsed<NewEvent> {
  const parsed = parseEventChanges(body);
  if (!parsed.ok) return parsed;
  const { start, end, timeZone, endTimeZone, dates, allDay = false, calendarId, ...rest } = parsed.value;
  if (!start || !end || !timeZone || !endTimeZone) return { ok: false };
  if (dates?.start !== allDay || dates?.end !== allDay || end <= start) return { ok: false };
  const guests = parseGuestNames((body as Record<string, unknown>).guests);
  if (!guests) return { ok: false };
  const emailGuests = parseEmailGuests((body as Record<string, unknown>).emailGuests);
  if (!emailGuests) return { ok: false };
  // Out of office and focus time are the User's own: no guests (from the Hub
  // or by email), always busy.
  const away = rest.kind !== undefined && rest.kind !== "event";
  if (away && (guests.length > 0 || emailGuests.length > 0)) return { ok: false };
  return {
    ok: true,
    value: {
      title: "",
      location: "",
      description: "",
      showAs: "busy",
      visibility: "default",
      rrule: null,
      kind: "event",
      declineMessage: "",
      silenceNotifications: false,
      ...rest,
      ...(away ? { showAs: "busy" as const } : {}),
      allDay,
      start,
      end,
      timeZone,
      endTimeZone,
      ...(calendarId === undefined ? {} : { calendarId }),
      ...(guests.length > 0 ? { guests } : {}),
      ...(emailGuests.length > 0 ? { emailGuests } : {}),
    },
  };
}

const MAX_GUESTS = 500;

/**
 * A new event's `guests`: usernames, or guests as an event lists them
 * (`{ username }`, so a deleted event can be put back); null if malformed.
 */
function parseGuestNames(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_GUESTS) return null;
  const names: string[] = [];
  for (const item of value) {
    const name = typeof item === "string" ? item : (item as { username?: unknown } | null)?.username;
    if (typeof name !== "string" || name.trim() === "") return null;
    names.push(name.trim());
  }
  return names;
}

/**
 * A new event's `emailGuests`: addresses, or outside guests as an event
 * lists them (`{ email }`, so a deleted event can be put back); null if
 * malformed.
 */
function parseEmailGuests(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_EMAIL_GUESTS) return null;
  const emails: string[] = [];
  for (const item of value) {
    const email = normalizeEmail(typeof item === "string" ? item : (item as { email?: unknown } | null)?.email);
    if (!email) return null;
    emails.push(email);
  }
  return emails;
}

/** The columns an event's fields are stored in. */
function columns(event: Omit<Master, "id" | "calendarId">) {
  return {
    title: event.title,
    allDay: event.allDay,
    startsAt: event.start,
    endsAt: event.end,
    timeZone: event.timeZone,
    endTimeZone: event.endTimeZone,
    location: event.location,
    description: event.description,
    showAs: event.showAs,
    visibility: event.visibility,
    rrule: event.rrule,
    kind: event.kind,
    declineMessage: event.declineMessage,
    silenceNotifications: event.silenceNotifications,
  };
}

/** `bookings`: told before an event is deleted, so a booking made from it is cancelled with an email (`src/booking-pages.ts`). */
export function createEvents(
  db: NodePgDatabase,
  clock: Clock,
  calendars: Calendars,
  outside: OutsideGuests,
  notifier?: InvitationNotifier,
  bookings?: Pick<BookingPages, "eventDeleting">,
): Events {
  /**
   * The full event as the User sees it at `level`: its creator's current
   * username, organizer, guest permissions, the guests they may see and
   * their own invitation. A guest sees it on their own default calendar.
   */
  async function present(
    user: User,
    event: Master & { originalStart?: Date; exceptions?: EventException[] },
    row: typeof events.$inferSelect,
    level: EventLevel,
    guest: GuestRow | null,
    tx: NodePgDatabase = db,
  ): Promise<Event> {
    const [creator] = row.createdBy
      ? await tx.select({ sub: users.sub, username: users.username }).from(users).where(eq(users.sub, row.createdBy))
      : [];
    const guestPermissions = permissionsOf(row);
    const calendarId = level === "guest" ? ((await calendars.defaultFor(user))?.id ?? event.calendarId) : event.calendarId;
    return {
      ...event,
      calendarId,
      createdBy: creator ?? null,
      organizer: await organizerOf(tx, row.calendarId),
      guestPermissions,
      guests: await guestsFor(tx, row.id, user.sub, level, guestPermissions),
      emailGuests: await outside.listFor(tx, row.id, level, guestPermissions),
      // Only for the guest's view: an editor of the calendar who is also
      // invited sees the event as the calendar has it.
      ...(guest && level === "guest" ? { invitation: { response: guest.response as Invitation["response"], hidden: guest.hidden } } : {}),
    };
  }

  async function exceptionsOf(ids: string[], tx: NodePgDatabase = db): Promise<Map<string, EventException[]>> {
    const found = new Map<string, EventException[]>();
    if (ids.length === 0) return found;
    const rows = await tx.select().from(eventExceptions).where(inArray(eventExceptions.eventId, ids));
    for (const row of rows) {
      const list = found.get(row.eventId) ?? [];
      list.push({ originalStart: row.originalStart, cancelled: row.cancelled, changes: fromJson(row.changes) });
      found.set(row.eventId, list);
    }
    return found;
  }

  /**
   * The event's row, the User's calendar role and their invitation; null
   * if they can't see it at all (neither through its calendar nor as a
   * guest).
   */
  async function visible(user: User, id: string) {
    if (!isUuid(id)) return null;
    const [row] = await db.select().from(events).where(eq(events.id, id));
    if (!row) return null;
    const role = await calendars.access(user, row.calendarId);
    const guest = await guestRow(db, id, user.sub);
    if (!role && !guest) return null;
    return { row, role, guest };
  }

  /** Users named `usernames` who may be invited (not the organizer); "unknown-user" if any is unknown. */
  async function invitees(usernames: string[], calendarId: string): Promise<string[] | "unknown-user"> {
    const organizer = await organizerOf(db, calendarId);
    const subs: string[] = [];
    for (const name of usernames) {
      const person = await findUser(db, name);
      if (!person) return "unknown-user";
      if (person.sub !== organizer?.sub) subs.push(person.sub);
    }
    return subs;
  }

  /** Writes a series back: the event's fields and the whole list of its exceptions. */
  async function store(tx: NodePgDatabase, stored: Stored) {
    await tx
      .update(events)
      .set({ calendarId: stored.master.calendarId, ...columns(stored.master), updatedAt: clock.now() })
      .where(eq(events.id, stored.master.id));
    // Only rows that change are written, so live updates hear of real changes only.
    const before = new Map(
      ((await exceptionsOf([stored.master.id], tx)).get(stored.master.id) ?? []).map((e) => [e.originalStart.getTime(), e]),
    );
    for (const exception of stored.exceptions) {
      const old = before.get(exception.originalStart.getTime());
      before.delete(exception.originalStart.getTime());
      const row = { cancelled: exception.cancelled, changes: toJson(exception.changes) };
      if (old && old.cancelled === row.cancelled && JSON.stringify(toJson(old.changes)) === JSON.stringify(row.changes)) continue;
      await tx
        .insert(eventExceptions)
        .values({ eventId: stored.master.id, originalStart: exception.originalStart, ...row })
        .onConflictDoUpdate({ target: [eventExceptions.eventId, eventExceptions.originalStart], set: row });
    }
    for (const gone of before.values()) {
      await tx
        .delete(eventExceptions)
        .where(and(eq(eventExceptions.eventId, stored.master.id), eq(eventExceptions.originalStart, gone.originalStart)));
    }
  }

  /** The event row locked for an edit, with its exceptions. */
  async function locked(tx: NodePgDatabase, id: string) {
    const [row] = await tx.select().from(events).where(eq(events.id, id)).for("update");
    if (!row) return null;
    const exceptions = (await exceptionsOf([id], tx)).get(id) ?? [];
    return { row, stored: { master: toMaster(row), exceptions } satisfies Stored };
  }

  /**
   * Tells an event's guests it changed (and its organizer, when a guest
   * allowed to change it did). `calendarId` is where the event was.
   */
  async function tellChanged(tx: NodePgDatabase, user: User, level: string, event: Master, calendarId: string, occurrence?: Date) {
    if (!notifier) return;
    const to = await guestsToTell(tx, event.id);
    if (to.length === 0) return;
    if (level === "guest") {
      const organizer = await organizerOf(tx, calendarId);
      if (organizer) to.push(organizer.sub);
    }
    await notifier.queue(tx, user, { type: "changed", event, to, ...(occurrence ? { occurrence } : {}) });
  }

  /**
   * After an edit: out of office (always the editing owner's) declines the
   * owner's invitations it now covers; another event declines its guests
   * now away all through it (see `src/away.ts`).
   */
  async function declineForAbsences(tx: NodePgDatabase, user: User, event: Master) {
    if (event.kind === "outOfOffice") await declineInvitationsWhileAway(tx, user.sub);
    else await declineAwayGuests(tx, event.id);
  }

  const self: Events = {
    async create(user, input) {
      const calendarId = input.calendarId ?? (await calendars.defaultFor(user))?.id;
      const role = calendarId && (await calendars.access(user, calendarId));
      if (!calendarId || !role) return "not-found";
      if (eventAccess(role, input.visibility) !== "edit") return "forbidden";
      // Out of office and focus time are their calendar owner's (see `src/away.ts`).
      if (input.kind !== "event" && role !== "owner") return "forbidden";
      const guests = await invitees(input.guests ?? [], calendarId);
      if (guests === "unknown-user") return guests;
      const now = clock.now();
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(events)
          .values({
            calendarId,
            ...columns(input),
            ...permissionColumns({ ...DEFAULT_GUEST_PERMISSIONS, ...input.guestPermissions }),
            createdBy: user.sub,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        const master = toMaster(row!);
        const exceptions = master.rrule ? (input.exceptions ?? []).filter((e) => isStartOf(master, e.originalStart)) : [];
        if (exceptions.length > 0) await store(tx, { master, exceptions });
        const invited = await addGuests(tx, master.id, guests, now);
        await notifier?.queue(tx, user, { type: "invited", event: master, to: invited });
        // Only the calendar's owner makes out of office (checked above).
        if (master.kind === "outOfOffice") await declineInvitationsWhileAway(tx, user.sub);
        if (outside.enabled && input.emailGuests) await outside.invite(tx, master.id, input.emailGuests);
        return present(user, { ...master, ...(master.rrule ? { exceptions } : {}) }, row!, "edit", null, tx);
      });
    },

    async get(user, id, occurrence) {
      const found = await visible(user, id);
      if (!found) return null;
      let event: Master & { originalStart?: Date; exceptions?: EventException[] } = toMaster(found.row);
      if (event.rrule) {
        const exceptions = (await exceptionsOf([id])).get(id) ?? [];
        if (occurrence) {
          const shown = occurrenceAt({ master: event, exceptions }, occurrence);
          if (!shown) return null;
          event = shown;
        } else event = { ...event, exceptions };
      } else if (occurrence) return null;
      const level = levelOf(found.role, found.guest, event.visibility);
      if (!level || level === "busy") return null;
      return present(user, event, found.row, level, found.guest);
    },

    async duplicate(user, id) {
      const found = await self.get(user, id);
      if (!found) return "not-found";
      // The copy is the duplicating User's: create records them as its
      // creator. Guests aren't copied: a copy shouldn't invite anyone by
      // surprise (and a guest's copy lands on their own calendar).
      const { id: _id, createdBy: _createdBy, originalStart: _originalStart, organizer: _organizer, guests: _guests, invitation: _invitation, emailGuests: _emailGuests, ...fields } =
        found;
      const copy = await self.create(user, fields);
      // The copy is theirs: it keeps their own reminders, nobody else's.
      if (typeof copy === "object") await copyReminders(db, found.id, copy.id, user.sub);
      return copy;
    },

    async update(user, id, input, target) {
      const found = await visible(user, id);
      const level = found && levelOf(found.role, found.guest, found.row.visibility as Event["visibility"]);
      if (!found || !level || level === "busy") return "not-found";
      if (level === "read" || (level === "guest" && !found.row.guestsModify)) return "forbidden";
      let changes = input;
      if (level === "guest") {
        // A guest changes the event, not where it lives or what guests may do.
        if (changes.guestPermissions) return "forbidden";
        if (changes.calendarId !== undefined) {
          if (changes.calendarId !== (await calendars.defaultFor(user))?.id) return "forbidden";
          const { calendarId: _calendarId, ...rest } = changes;
          changes = rest;
        }
      } else if (changes.calendarId !== undefined && changes.calendarId !== found.row.calendarId) {
        // Moving to another calendar needs edit access there too.
        const role = await calendars.access(user, changes.calendarId);
        if (!role) return "not-found";
        if (eventAccess(role, changes.visibility ?? (found.row.visibility as Event["visibility"])) !== "edit") return "forbidden";
      }
      const kind = changes.kind ?? (found.row.kind as EventKind);
      if (kind !== "event") {
        // Out of office and focus time: their calendar owner's, always busy, no guests.
        const role = changes.calendarId === undefined ? found.role : await calendars.access(user, changes.calendarId);
        if (role !== "owner") return "forbidden";
        if (changes.showAs === "free") return "invalid";
        if (found.row.kind === "event") {
          if (await hasGuests(db, id)) return "invalid";
          changes = { ...changes, showAs: "busy" };
        }
      }
      const { guestPermissions, ...seriesChanges } = changes;
      return db.transaction(async (tx) => {
        if (guestPermissions && Object.keys(guestPermissions).length > 0) {
          await tx.update(events).set(permissionColumns(guestPermissions)).where(eq(events.id, id));
        }
        const current = await locked(tx, id);
        if (!current) return "not-found";
        const { stored, row } = current;
        if (target && !occurrenceAt(stored, target.occurrence)) return "not-found";
        const scope = target && !(target.scope === "following" && target.occurrence.getTime() === stored.master.start.getTime()) ? target.scope : "all";

        if (scope === "this") {
          const next = editOccurrence(stored, target!.occurrence, seriesChanges);
          if (!next) return "invalid";
          await store(tx, next);
          const before = occurrenceAt(stored, target!.occurrence)!;
          const after = occurrenceAt(next, target!.occurrence)!;
          if (noticeable(before) !== noticeable(after)) await tellChanged(tx, user, level, after, row.calendarId, target!.occurrence);
          await outside.changed(tx, stored, next);
          await declineForAbsences(tx, user, next.master);
          return present(user, occurrenceAt(next, target!.occurrence)!, row, level, found.guest, tx);
        }
        if (scope === "following") {
          const { before, after } = splitSeries(stored, target!.occurrence);
          // The series' own rule sent back (a form sends every field) means
          // "keep the rule": the new series carries the rest of it (a COUNT
          // less what came before), which reads differently.
          const { rrule, ...rest } = seriesChanges;
          const next = editSeries(after, rrule === stored.master.rrule ? rest : seriesChanges, target!.occurrence);
          if (!next) return "invalid";
          await store(tx, before);
          await outside.changed(tx, stored, before);
          const now = clock.now();
          const [created] = await tx
            .insert(events)
            .values({
              calendarId: next.master.calendarId,
              ...columns(next.master),
              ...permissionColumns(permissionsOf(row)),
              createdBy: row.createdBy,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          await store(tx, { master: toMaster(created!), exceptions: next.exceptions });
          // The new series is the same meeting going on: see `copyGuestsToSplit`.
          await copyGuestsToSplit(tx, id, created!.id, target!.occurrence);
          await outside.split(tx, id, { master: toMaster(created!), exceptions: next.exceptions });
          // Still the same event to everyone: their reminders carry over.
          await copyReminders(tx, id, created!.id);
          if (fingerprint(after) !== fingerprint(next)) await tellChanged(tx, user, level, toMaster(created!), row.calendarId, target!.occurrence);
          await declineForAbsences(tx, user, before.master);
          await declineForAbsences(tx, user, toMaster(created!));
          return present(user, toMaster(created!), created!, level, found.guest && (await guestRow(tx, created!.id, user.sub)), tx);
        }
        const next = editSeries(stored, seriesChanges, target?.occurrence);
        if (!next) return "invalid";
        await store(tx, next);
        if (fingerprint(stored) !== fingerprint(next)) await tellChanged(tx, user, level, next.master, row.calendarId);
        await outside.changed(tx, stored, next);
        await declineForAbsences(tx, user, next.master);
        return present(user, next.master, row, level, found.guest, tx);
      });
    },

    async remove(user, id, target) {
      const found = await visible(user, id);
      const level = found && levelOf(found.role, found.guest, found.row.visibility as Event["visibility"]);
      if (!found || !level || level === "busy") return "not-found";
      // A guest removes an event from their calendar by declining it (and hiding it).
      if (level !== "edit") return "forbidden";
      return db.transaction(async (tx) => {
        const current = await locked(tx, id);
        if (!current) return "not-found";
        const { stored } = current;
        if (target && !occurrenceAt(stored, target.occurrence)) return "not-found";
        const first = target?.occurrence.getTime() === stored.master.start.getTime();
        const to = await guestsToTell(tx, id);
        const event = stored.master;
        let next: Stored | null = null;
        if (target?.scope === "this") next = cancelOccurrence(stored, target.occurrence);
        else if (target?.scope === "following" && !first) next = splitSeries(stored, target.occurrence).before;
        if (next) {
          await store(tx, next);
          await outside.changed(tx, stored, next);
          await notifier?.queue(tx, user, {
            type: "cancelled",
            event,
            to,
            occurrence: occurrenceAt(stored, target!.occurrence)!.start,
            ...(target!.scope === "following" ? { following: true } : {}),
          });
        } else {
          await outside.deleting(tx, stored);
          await bookings?.eventDeleting(tx, id);
          await tx.delete(events).where(eq(events.id, id));
          await notifier?.queue(tx, user, { type: "cancelled", event, to });
        }
        return "deleted";
      });
    },

    async occurrences(user, range) {
      const roles = await calendars.roles(user);
      const invitations = await invitationsOf(db, user.sub);
      if (roles.size === 0 && invitations.size === 0) return [];
      // All-day events are stored at 00:00 UTC, but their dates begin up to
      // 14 hours earlier or 12 later in the viewer's zone: fetch a day
      // either side and let expansion decide. A repeating event is fetched
      // whenever it began before the range ends; expansion finds its
      // occurrences (changed ones may have moved anywhere).
      const inRange = or(
        and(
          isNull(events.rrule),
          lt(events.startsAt, new Date(range.end.getTime() + DAY_MS)),
          gt(events.endsAt, new Date(range.start.getTime() - DAY_MS)),
        ),
        isNotNull(events.rrule),
      );
      // The User's calendars' events, and those they're invited to.
      const visibleTo = [
        ...(roles.size > 0 ? [inArray(events.calendarId, [...roles.keys()])] : []),
        ...(invitations.size > 0 ? [inArray(events.id, [...invitations.keys()])] : []),
      ];
      const rows = await db
        .select()
        .from(events)
        .where(and(or(...visibleTo), inRange));
      const exceptions = await exceptionsOf(rows.filter((r) => r.rrule).map((r) => r.id));
      const shown = rows.map((row) => ({ ...toMaster(row), exceptions: exceptions.get(row.id) ?? [] }));
      // Invitations show on the guest's own default calendar.
      const home = invitations.size > 0 ? (await calendars.defaultFor(user))?.id : undefined;
      return expandOccurrences(shown, range).flatMap((o): Occurrence[] => {
        const role = roles.get(o.calendarId) ?? null;
        const invitation = invitations.get(o.eventId) ?? null;
        const level = levelOf(role, invitation, o.visibility);
        if (level === "guest") {
          if (invitation!.hidden || !home) return [];
          return [{ ...o, calendarId: home, invitation: { response: invitation!.response as Invitation["response"] } }];
        }
        if (level === "edit" || level === "read") return [o];
        return level === "busy" && o.showAs === "busy" ? [busyBlock(o)] : [];
      });
    },
  };
  return self;
}

/**
 * An occurrence as someone who may only see it as busy gets it: its time
 * and calendar, no title, location, event id or original start (which
 * would tie occurrences together), marked `busyOnly`.
 */
function busyBlock({ originalStart: _originalStart, ...o }: Occurrence): Occurrence {
  return { ...o, eventId: "", title: "", location: "", showAs: "busy", visibility: "private", kind: "event", busyOnly: true };
}

export function toMaster(row: typeof events.$inferSelect): Master {
  return {
    id: row.id,
    calendarId: row.calendarId,
    title: row.title,
    allDay: row.allDay,
    start: row.startsAt,
    end: row.endsAt,
    timeZone: row.timeZone,
    endTimeZone: row.endTimeZone,
    location: row.location,
    description: row.description,
    showAs: row.showAs as Event["showAs"],
    visibility: row.visibility as Event["visibility"],
    rrule: row.rrule,
    kind: row.kind as EventKind,
    declineMessage: row.declineMessage,
    silenceNotifications: row.silenceNotifications,
  };
}

/** An exception's changes as stored (times as ISO strings). */
function toJson(changes: Partial<OccurrenceFields>): Record<string, unknown> {
  const { start, end, ...rest } = changes;
  return { ...rest, ...(start ? { start: start.toISOString() } : {}), ...(end ? { end: end.toISOString() } : {}) };
}

export function fromJson(json: unknown): Partial<OccurrenceFields> {
  const { start, end, ...rest } = (json ?? {}) as Record<string, unknown>;
  return {
    ...(rest as Partial<OccurrenceFields>),
    ...(typeof start === "string" ? { start: new Date(start) } : {}),
    ...(typeof end === "string" ? { end: new Date(end) } : {}),
  };
}

/** What guests are told about when it changes: when, where and what, not how it shows or who sees it. */
function noticeable(e: Master): string {
  return JSON.stringify([e.title, e.allDay, e.start, e.end, e.timeZone, e.endTimeZone, e.location, e.description, e.rrule]);
}

/** `noticeable` for a whole series, its exceptions included. */
function fingerprint(stored: Stored): string {
  return JSON.stringify([noticeable(stored.master), stored.exceptions]);
}

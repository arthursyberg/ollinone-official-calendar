import { and, eq, gt, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { eventAccess, isUuid, type Calendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { eventExceptions, events, users } from "./db/schema.ts";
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
import type { User } from "./sessions.ts";
import { canonicalTimeZone, DAY_MS, parseDate, parseInstant } from "./time.ts";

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
  /** "forbidden" if the User sees the calendar but may not add to it. */
  create(user: User, input: NewEvent): Promise<Event | "not-found" | "forbidden">;
  /** Null unless the User may read the event's (or that occurrence's) details. */
  get(user: User, id: string, occurrence?: Date): Promise<Event | null>;
  /**
   * Applies `changes`; "invalid" if the result would end before it starts,
   * "forbidden" if the User may only read it. With a target it returns the
   * changed occurrence ("this"), the new series ("following") or the
   * series ("all").
   */
  update(user: User, id: string, changes: EventChanges, target?: OccurrenceTarget): Promise<Event | "not-found" | "forbidden" | "invalid">;
  /**
   * A new event copying every field of the event (a repeating one's rule
   * and exceptions too), in the same calendar (which the User must be able
   * to edit).
   */
  duplicate(user: User, id: string): Promise<Event | "not-found" | "forbidden">;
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
}

/** One occurrence of a repeating event, and which occurrences an edit means. */
export interface OccurrenceTarget {
  occurrence: Date;
  scope: (typeof SCOPES)[number];
}

/** A new event; without `calendarId` it goes to the User's default calendar. */
export interface NewEvent extends Omit<Event, "id" | "calendarId" | "createdBy" | "originalStart" | "exceptions"> {
  /** A repeating event's exceptions (putting a deleted series back). */
  exceptions?: EventException[];
  calendarId?: string;
}

/** Changes to an event (see `Changes` in `src/series.ts`). */
export type EventChanges = Changes;

const MAX = { title: 1000, location: 1000, description: 20_000 };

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
    const { dates: _dates, rrule: _rrule, calendarId: _calendarId, exceptions: _exceptions, ...fields } = parsed.value;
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
  return {
    ok: true,
    value: {
      title: "",
      location: "",
      description: "",
      showAs: "busy",
      visibility: "default",
      rrule: null,
      ...rest,
      allDay,
      start,
      end,
      timeZone,
      endTimeZone,
      ...(calendarId === undefined ? {} : { calendarId }),
    },
  };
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
  };
}

export function createEvents(db: NodePgDatabase, clock: Clock, calendars: Calendars): Events {
  /** The full event, with its creator's current username. */
  async function withCreator(event: Master & { originalStart?: Date }, createdBy: string | null, tx: NodePgDatabase = db): Promise<Event> {
    const [creator] = createdBy
      ? await tx.select({ sub: users.sub, username: users.username }).from(users).where(eq(users.sub, createdBy))
      : [];
    return { ...event, createdBy: creator ?? null };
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

  /** The event's row and what the User may do with it; null if they can't see it at all. */
  async function visible(user: User, id: string) {
    if (!isUuid(id)) return null;
    const [row] = await db.select().from(events).where(eq(events.id, id));
    const role = row && (await calendars.access(user, row.calendarId));
    if (!row || !role) return null;
    return { row, role };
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

  const self: Events = {
    async create(user, input) {
      const calendarId = input.calendarId ?? (await calendars.defaultFor(user))?.id;
      const role = calendarId && (await calendars.access(user, calendarId));
      if (!calendarId || !role) return "not-found";
      if (eventAccess(role, input.visibility) !== "edit") return "forbidden";
      const now = clock.now();
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(events)
          .values({ calendarId, ...columns(input), createdBy: user.sub, createdAt: now, updatedAt: now })
          .returning();
        const master = toMaster(row!);
        const exceptions = master.rrule ? (input.exceptions ?? []).filter((e) => isStartOf(master, e.originalStart)) : [];
        if (exceptions.length > 0) await store(tx, { master, exceptions });
        return { ...master, ...(master.rrule ? { exceptions } : {}), createdBy: { sub: user.sub, username: user.username } };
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
      if (eventAccess(found.role, event.visibility) === "busy") return null;
      return withCreator(event, found.row.createdBy);
    },

    async duplicate(user, id) {
      const found = await self.get(user, id);
      if (!found) return "not-found";
      // The copy is the duplicating User's: create records them as its creator.
      const { id: _id, createdBy: _createdBy, originalStart: _originalStart, ...fields } = found;
      const copy = await self.create(user, fields);
      // The copy is theirs: it keeps their own reminders, nobody else's.
      if (typeof copy === "object") await copyReminders(db, found.id, copy.id, user.sub);
      return copy;
    },

    async update(user, id, changes, target) {
      const found = await visible(user, id);
      if (!found || eventAccess(found.role, found.row.visibility as Event["visibility"]) === "busy") return "not-found";
      if (eventAccess(found.role, found.row.visibility as Event["visibility"]) !== "edit") return "forbidden";
      if (changes.calendarId !== undefined && changes.calendarId !== found.row.calendarId) {
        // Moving to another calendar needs edit access there too.
        const role = await calendars.access(user, changes.calendarId);
        if (!role) return "not-found";
        if (eventAccess(role, changes.visibility ?? (found.row.visibility as Event["visibility"])) !== "edit") return "forbidden";
      }
      return db.transaction(async (tx) => {
        const current = await locked(tx, id);
        if (!current) return "not-found";
        const { stored, row } = current;
        if (target && !occurrenceAt(stored, target.occurrence)) return "not-found";
        const scope = target && !(target.scope === "following" && target.occurrence.getTime() === stored.master.start.getTime()) ? target.scope : "all";

        if (scope === "this") {
          const next = editOccurrence(stored, target!.occurrence, changes);
          if (!next) return "invalid";
          await store(tx, next);
          return withCreator(occurrenceAt(next, target!.occurrence)!, row.createdBy, tx);
        }
        if (scope === "following") {
          const { before, after } = splitSeries(stored, target!.occurrence);
          // The series' own rule sent back (a form sends every field) means
          // "keep the rule": the new series carries the rest of it (a COUNT
          // less what came before), which reads differently.
          const { rrule, ...rest } = changes;
          const next = editSeries(after, rrule === stored.master.rrule ? rest : changes, target!.occurrence);
          if (!next) return "invalid";
          await store(tx, before);
          const now = clock.now();
          const [created] = await tx
            .insert(events)
            .values({ calendarId: next.master.calendarId, ...columns(next.master), createdBy: row.createdBy, createdAt: now, updatedAt: now })
            .returning();
          await store(tx, { master: toMaster(created!), exceptions: next.exceptions });
          // Still the same event to everyone: their reminders carry over.
          await copyReminders(tx, id, created!.id);
          return withCreator(toMaster(created!), row.createdBy, tx);
        }
        const next = editSeries(stored, changes, target?.occurrence);
        if (!next) return "invalid";
        await store(tx, next);
        return withCreator(next.master, row.createdBy, tx);
      });
    },

    async remove(user, id, target) {
      const found = await visible(user, id);
      if (!found || eventAccess(found.role, found.row.visibility as Event["visibility"]) === "busy") return "not-found";
      if (eventAccess(found.role, found.row.visibility as Event["visibility"]) !== "edit") return "forbidden";
      return db.transaction(async (tx) => {
        const current = await locked(tx, id);
        if (!current) return "not-found";
        const { stored } = current;
        if (target && !occurrenceAt(stored, target.occurrence)) return "not-found";
        const first = target?.occurrence.getTime() === stored.master.start.getTime();
        if (target?.scope === "this") await store(tx, cancelOccurrence(stored, target.occurrence));
        else if (target?.scope === "following" && !first) await store(tx, splitSeries(stored, target.occurrence).before);
        else await tx.delete(events).where(eq(events.id, id));
        return "deleted";
      });
    },

    async occurrences(user, range) {
      const roles = await calendars.roles(user);
      if (roles.size === 0) return [];
      // All-day events are stored at 00:00 UTC, but their dates begin up to
      // 14 hours earlier or 12 later in the viewer's zone: fetch a day
      // either side and let expansion decide. A repeating event is fetched
      // whenever it began before the range ends; expansion finds its
      // occurrences (changed ones may have moved anywhere).
      const rows = await db
        .select()
        .from(events)
        .where(
          and(
            inArray(events.calendarId, [...roles.keys()]),
            or(
              and(
                isNull(events.rrule),
                lt(events.startsAt, new Date(range.end.getTime() + DAY_MS)),
                gt(events.endsAt, new Date(range.start.getTime() - DAY_MS)),
              ),
              isNotNull(events.rrule),
            ),
          ),
        );
      const exceptions = await exceptionsOf(rows.filter((r) => r.rrule).map((r) => r.id));
      const shown = rows.map((row) => ({ ...toMaster(row), exceptions: exceptions.get(row.id) ?? [] }));
      return expandOccurrences(shown, range).flatMap((o) => {
        if (eventAccess(roles.get(o.calendarId)!, o.visibility) !== "busy") return [o];
        return o.showAs === "busy" ? [busyBlock(o)] : [];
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
  return { ...o, eventId: "", title: "", location: "", showAs: "busy", visibility: "private", busyOnly: true };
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

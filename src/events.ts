import { and, eq, gt, inArray, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { eventAccess, isUuid, type Calendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { events, users } from "./db/schema.ts";
import { expandOccurrences, type EventRecord, type Occurrence, type OccurrenceRange } from "./occurrences.ts";
import type { User } from "./sessions.ts";
import { canonicalTimeZone, parseInstant } from "./time.ts";

/**
 * Events: creating, reading, editing and deleting them, and the
 * occurrences in a range. Access goes through `Calendars.access`; a
 * calendar or event the User can't see is "not found".
 */
export interface Events {
  /** "forbidden" if the User sees the calendar but may not add to it. */
  create(user: User, input: NewEvent): Promise<Event | "not-found" | "forbidden">;
  /** Null unless the User may read the event's details. */
  get(user: User, id: string): Promise<Event | null>;
  /**
   * Applies `changes`; "invalid" if the result would end before it starts,
   * "forbidden" if the User may only read it. A `calendarId` moves the
   * event, which needs edit access to both calendars ("not-found" if the
   * User can't see the target, "forbidden" if they may only read it).
   */
  update(user: User, id: string, changes: EventChanges): Promise<Event | "not-found" | "forbidden" | "invalid">;
  /** A new event copying every field of the event, in the same calendar (which the User must be able to edit). */
  duplicate(user: User, id: string): Promise<Event | "not-found" | "forbidden">;
  remove(user: User, id: string): Promise<"deleted" | "not-found" | "forbidden">;
  /** What the User may see in the range; events they may only see as busy come as busy blocks (see `busyBlock`). */
  occurrences(user: User, range: OccurrenceRange): Promise<Occurrence[]>;
}

export const SHOW_AS = ["busy", "free"] as const;
export const VISIBILITIES = ["default", "public", "private"] as const;

export interface Event extends EventRecord {
  description: string;
  /** Who created it; null once that User is erased ("deleted user"). */
  createdBy: { sub: string; username: string } | null;
}

/** A new event; without `calendarId` it goes to the User's default calendar. */
export interface NewEvent extends Omit<Event, "id" | "calendarId" | "createdBy"> {
  calendarId?: string;
}

export type EventChanges = Partial<Omit<Event, "id" | "createdBy">>;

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
  for (const field of ["start", "end"] as const) {
    if (b[field] === undefined) continue;
    const date = parseInstant(b[field]);
    if (!date) return { ok: false };
    changes[field] = date;
  }
  if (b.timeZone !== undefined) {
    const zone = canonicalTimeZone(b.timeZone);
    if (!zone) return { ok: false };
    changes.timeZone = zone;
  }
  if (b.calendarId !== undefined) {
    if (typeof b.calendarId !== "string") return { ok: false };
    changes.calendarId = b.calendarId;
  }
  if (b.showAs !== undefined) {
    if (!SHOW_AS.includes(b.showAs as never)) return { ok: false };
    changes.showAs = b.showAs as Event["showAs"];
  }
  if (b.visibility !== undefined) {
    if (!VISIBILITIES.includes(b.visibility as never)) return { ok: false };
    changes.visibility = b.visibility as Event["visibility"];
  }
  return { ok: true, value: changes };
}

/** Reads a new event from a JSON body: `start`, `end` and `timeZone` are required. */
export function parseNewEvent(body: unknown): Parsed<NewEvent> {
  const parsed = parseEventChanges(body);
  if (!parsed.ok) return parsed;
  const { start, end, timeZone, calendarId, ...rest } = parsed.value;
  if (!start || !end || !timeZone || end <= start) return { ok: false };
  return {
    ok: true,
    value: {
      title: "",
      location: "",
      description: "",
      showAs: "busy",
      visibility: "default",
      ...rest,
      start,
      end,
      timeZone,
      ...(calendarId === undefined ? {} : { calendarId }),
    },
  };
}

export function createEvents(db: NodePgDatabase, clock: Clock, calendars: Calendars): Events {
  /** The full event, with its creator's current username. */
  async function withCreator(row: typeof events.$inferSelect, tx: NodePgDatabase = db): Promise<Event> {
    const [creator] = row.createdBy
      ? await tx.select({ sub: users.sub, username: users.username }).from(users).where(eq(users.sub, row.createdBy))
      : [];
    return { ...toEvent(row), createdBy: creator ?? null };
  }

  /** The event's row and what the User may do with it; null if they may not read its details. */
  async function visible(user: User, id: string) {
    if (!isUuid(id)) return null;
    const [row] = await db.select().from(events).where(eq(events.id, id));
    const role = row && (await calendars.access(user, row.calendarId));
    if (!row || !role) return null;
    const may = eventAccess(role, row.visibility as Event["visibility"]);
    return may === "busy" ? null : { row, may };
  }

  const self: Events = {
    async create(user, input) {
      const calendarId = input.calendarId ?? (await calendars.defaultFor(user))?.id;
      const role = calendarId && (await calendars.access(user, calendarId));
      if (!calendarId || !role) return "not-found";
      if (eventAccess(role, input.visibility) !== "edit") return "forbidden";
      const now = clock.now();
      const [row] = await db
        .insert(events)
        .values({
          calendarId,
          title: input.title,
          startsAt: input.start,
          endsAt: input.end,
          timeZone: input.timeZone,
          location: input.location,
          description: input.description,
          showAs: input.showAs,
          visibility: input.visibility,
          createdBy: user.sub,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return { ...toEvent(row!), createdBy: { sub: user.sub, username: user.username } };
    },

    async get(user, id) {
      const found = await visible(user, id);
      return found ? withCreator(found.row) : null;
    },

    async update(user, id, changes) {
      const found = await visible(user, id);
      if (!found) return "not-found";
      if (found.may !== "edit") return "forbidden";
      if (changes.calendarId !== undefined && changes.calendarId !== found.row.calendarId) {
        const target = await calendars.access(user, changes.calendarId);
        if (!target) return "not-found";
        const visibility = changes.visibility ?? (found.row.visibility as Event["visibility"]);
        if (eventAccess(target, visibility) !== "edit") return "forbidden";
      }
      return db.transaction(async (tx) => {
        const [locked] = await tx.select().from(events).where(eq(events.id, id)).for("update");
        if (!locked) return "not-found";
        const current = toEvent(locked);
        const next = { ...current, ...changes };
        if (next.end <= next.start) return "invalid";
        const [row] = await tx
          .update(events)
          .set({
            calendarId: next.calendarId,
            title: next.title,
            startsAt: next.start,
            endsAt: next.end,
            timeZone: next.timeZone,
            location: next.location,
            description: next.description,
            showAs: next.showAs,
            visibility: next.visibility,
            updatedAt: clock.now(),
          })
          .where(eq(events.id, id))
          .returning();
        return withCreator(row!, tx);
      });
    },

    async duplicate(user, id) {
      const found = await visible(user, id);
      if (!found) return "not-found";
      // The copy is the duplicating User's: create records them as its creator.
      const { id: _id, calendarId, ...fields } = toEvent(found.row);
      return self.create(user, { ...fields, calendarId });
    },

    async remove(user, id) {
      const found = await visible(user, id);
      if (!found) return "not-found";
      if (found.may !== "edit") return "forbidden";
      const deleted = await db.delete(events).where(eq(events.id, id)).returning({ id: events.id });
      return deleted.length > 0 ? "deleted" : "not-found";
    },

    async occurrences(user, range) {
      const roles = await calendars.roles(user);
      if (roles.size === 0) return [];
      const rows = await db
        .select()
        .from(events)
        .where(and(inArray(events.calendarId, [...roles.keys()]), lt(events.startsAt, range.end), gt(events.endsAt, range.start)));
      const busyOnly = new Set<string>();
      const shown = rows.map(toEvent).filter((event) => {
        if (eventAccess(roles.get(event.calendarId)!, event.visibility) !== "busy") return true;
        busyOnly.add(event.id);
        return event.showAs === "busy";
      });
      return expandOccurrences(shown, range).map((o) => (busyOnly.has(o.eventId) ? busyBlock(o) : o));
    },
  };
  return self;
}

/**
 * An occurrence as someone who may only see it as busy gets it: its time
 * and calendar, no title, location or event id (which would tie
 * occurrences together), marked `busyOnly`.
 */
function busyBlock(o: Occurrence): Occurrence {
  return { ...o, eventId: "", title: "", location: "", showAs: "busy", visibility: "private", busyOnly: true };
}

function toEvent(row: typeof events.$inferSelect): Omit<Event, "createdBy"> {
  return {
    id: row.id,
    calendarId: row.calendarId,
    title: row.title,
    start: row.startsAt,
    end: row.endsAt,
    timeZone: row.timeZone,
    location: row.location,
    description: row.description,
    showAs: row.showAs as Event["showAs"],
    visibility: row.visibility as Event["visibility"],
  };
}

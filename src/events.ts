import { and, eq, gt, inArray, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isUuid, type Calendars, type Role } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { events } from "./db/schema.ts";
import { expandOccurrences, type EventRecord, type Occurrence, type OccurrenceRange } from "./occurrences.ts";
import type { User } from "./sessions.ts";
import { canonicalTimeZone, parseInstant } from "./time.ts";

/**
 * Events: creating, reading, editing and deleting them, and the
 * occurrences in a range. Access goes through `Calendars.access`; a
 * calendar or event the User can't see is "not found".
 */
export interface Events {
  create(user: User, input: NewEvent): Promise<Event | "not-found">;
  get(user: User, id: string): Promise<Event | null>;
  /**
   * Applies `changes`; "invalid" if the result would end before it starts.
   * A `calendarId` moves the event, which needs edit access to both calendars.
   */
  update(user: User, id: string, changes: EventChanges): Promise<Event | "not-found" | "invalid">;
  /** A new event copying every field of the event, in the same calendar. */
  duplicate(user: User, id: string): Promise<Event | "not-found">;
  remove(user: User, id: string): Promise<boolean>;
  occurrences(user: User, range: OccurrenceRange): Promise<Occurrence[]>;
}

export const SHOW_AS = ["busy", "free"] as const;
export const VISIBILITIES = ["default", "public", "private"] as const;

export interface Event extends EventRecord {
  description: string;
}

/** A new event; without `calendarId` it goes to the User's default calendar. */
export interface NewEvent extends Omit<Event, "id" | "calendarId"> {
  calendarId?: string;
}

export type EventChanges = Partial<Omit<Event, "id">>;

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
  /** The event's row, if the User may see it. */
  async function visible(user: User, id: string) {
    if (!isUuid(id)) return null;
    const [row] = await db.select().from(events).where(eq(events.id, id));
    if (!row || !(await calendars.access(user, row.calendarId))) return null;
    return row;
  }

  const self: Events = {
    async create(user, input) {
      const calendarId = input.calendarId ?? (await calendars.defaultFor(user))?.id;
      if (!calendarId || !(await calendars.access(user, calendarId))) return "not-found";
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
      return toEvent(row!);
    },

    async get(user, id) {
      const row = await visible(user, id);
      return row ? toEvent(row) : null;
    },

    async update(user, id, changes) {
      const row = await visible(user, id);
      if (!row) return "not-found";
      if (changes.calendarId !== undefined && changes.calendarId !== row.calendarId) {
        if (!canEdit(await calendars.access(user, changes.calendarId))) return "not-found";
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
        return toEvent(row!);
      });
    },

    async duplicate(user, id) {
      const row = await visible(user, id);
      if (!row) return "not-found";
      const { id: _id, calendarId, ...fields } = toEvent(row);
      return self.create(user, { ...fields, calendarId });
    },

    async remove(user, id) {
      if (!(await visible(user, id))) return false;
      const deleted = await db.delete(events).where(eq(events.id, id)).returning({ id: events.id });
      return deleted.length > 0;
    },

    async occurrences(user, range) {
      const ids = await calendars.visibleIds(user);
      if (ids.length === 0) return [];
      const rows = await db
        .select()
        .from(events)
        .where(and(inArray(events.calendarId, ids), lt(events.startsAt, range.end), gt(events.endsAt, range.start)));
      return expandOccurrences(rows.map(toEvent), range);
    },
  };
  return self;
}

/** Whether a role may change a calendar's events (sharing adds roles that can't). */
function canEdit(role: Role | null): boolean {
  return role === "owner";
}

function toEvent(row: typeof events.$inferSelect): Event {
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

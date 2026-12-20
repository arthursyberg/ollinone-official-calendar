import { and, eq, gt, inArray, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isUuid, type Calendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { events } from "./db/schema.ts";
import { expandOccurrences, type EventRecord, type Occurrence, type OccurrenceRange } from "./occurrences.ts";
import type { User } from "./sessions.ts";
import { canonicalTimeZone, DAY_MS, parseDate, parseInstant } from "./time.ts";

/**
 * Events: creating, reading, editing and deleting them, and the
 * occurrences in a range. Access goes through `Calendars.access`; a
 * calendar or event the User can't see is "not found".
 */
export interface Events {
  create(user: User, input: NewEvent): Promise<Event | "not-found">;
  get(user: User, id: string): Promise<Event | null>;
  /** Applies `changes`; "invalid" if the result would end before it starts. */
  update(user: User, id: string, changes: EventChanges): Promise<Event | "not-found" | "invalid">;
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

/**
 * Changes to an event. `start` and `end` of an all-day event are dates
 * (00:00 UTC, see `EventRecord`); `dates` says which of the given times
 * were written as dates, which must match whether the edited event is
 * all-day (checked by `applyChanges`).
 */
export type EventChanges = Partial<Omit<Event, "id" | "calendarId">> & {
  dates?: { start?: boolean; end?: boolean };
};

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
  return { ok: true, value: changes };
}

/**
 * Reads a new event from a JSON body: `start`, `end` and `timeZone` are
 * required; with `allDay: true` the times are dates, the end exclusive.
 */
export function parseNewEvent(body: unknown): Parsed<NewEvent> {
  const parsed = parseEventChanges(body);
  if (!parsed.ok) return parsed;
  const { start, end, timeZone, endTimeZone, dates, allDay = false, ...rest } = parsed.value;
  if (!start || !end || !timeZone || !endTimeZone) return { ok: false };
  if (dates?.start !== allDay || dates?.end !== allDay || end <= start) return { ok: false };
  const calendarId = (body as Record<string, unknown>).calendarId;
  if (calendarId !== undefined && typeof calendarId !== "string") return { ok: false };
  return {
    ok: true,
    value: {
      title: "",
      location: "",
      description: "",
      showAs: "busy",
      visibility: "default",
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

/**
 * The event after `changes`, or null if the result is invalid: it ends
 * before it starts, a time is written as a date on a timed event (or the
 * other way round), or it switches between all-day and timed without
 * both new times.
 */
function applyChanges(current: Event, changes: EventChanges): Event | null {
  const { dates, ...fields } = changes;
  const next = { ...current, ...fields };
  if (next.allDay !== current.allDay && (!changes.start || !changes.end)) return null;
  for (const field of ["start", "end"] as const) {
    if (changes[field] && dates?.[field] !== next.allDay) return null;
  }
  return next.end > next.start ? next : null;
}

export function createEvents(db: NodePgDatabase, clock: Clock, calendars: Calendars): Events {
  /** The event's row, if the User may see it. */
  async function visible(user: User, id: string) {
    if (!isUuid(id)) return null;
    const [row] = await db.select().from(events).where(eq(events.id, id));
    if (!row || !(await calendars.access(user, row.calendarId))) return null;
    return row;
  }

  return {
    async create(user, input) {
      const calendarId = input.calendarId ?? (await calendars.defaultFor(user))?.id;
      if (!calendarId || !(await calendars.access(user, calendarId))) return "not-found";
      const now = clock.now();
      const [row] = await db
        .insert(events)
        .values({
          calendarId,
          title: input.title,
          allDay: input.allDay,
          startsAt: input.start,
          endsAt: input.end,
          timeZone: input.timeZone,
          endTimeZone: input.endTimeZone,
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
      if (!(await visible(user, id))) return "not-found";
      return db.transaction(async (tx) => {
        const [locked] = await tx.select().from(events).where(eq(events.id, id)).for("update");
        if (!locked) return "not-found";
        const next = applyChanges(toEvent(locked), changes);
        if (!next) return "invalid";
        const [row] = await tx
          .update(events)
          .set({
            title: next.title,
            allDay: next.allDay,
            startsAt: next.start,
            endsAt: next.end,
            timeZone: next.timeZone,
            endTimeZone: next.endTimeZone,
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

    async remove(user, id) {
      if (!(await visible(user, id))) return false;
      const deleted = await db.delete(events).where(eq(events.id, id)).returning({ id: events.id });
      return deleted.length > 0;
    },

    async occurrences(user, range) {
      const ids = await calendars.visibleIds(user);
      if (ids.length === 0) return [];
      // All-day events are stored at 00:00 UTC, but their dates begin up to
      // 14 hours earlier or 12 later in the viewer's zone: fetch a day
      // either side and let expansion decide.
      const rows = await db
        .select()
        .from(events)
        .where(
          and(
            inArray(events.calendarId, ids),
            lt(events.startsAt, new Date(range.end.getTime() + DAY_MS)),
            gt(events.endsAt, new Date(range.start.getTime() - DAY_MS)),
          ),
        );
      return expandOccurrences(rows.map(toEvent), range);
    },
  };
}

function toEvent(row: typeof events.$inferSelect): Event {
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
  };
}

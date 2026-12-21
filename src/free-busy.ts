import { and, eq, gt, inArray, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Clock } from "./clock.ts";
import { calendars, eventExceptions, eventGuests, events, users } from "./db/schema.ts";
import { fromJson, toMaster } from "./events.ts";
import { expandOccurrences, type EventException, type EventRecord } from "./occurrences.ts";
import type { User } from "./sessions.ts";
import type { Settings, ViewSettings } from "./settings.ts";
import { DAY_MS, startOfDateIn, wallTime } from "./time.ts";

/**
 * Free/busy and Find a time. A User's busy blocks are the times taken by
 * the events of the calendars they own and the invitations they haven't
 * declined, where the event (or occurrence) shows as busy: only times,
 * merged where they touch or overlap, so nothing tells what or how many
 * events they are (private ones included). Calendars shared with them are
 * other people's time and don't count. Each User may hide their free/busy
 * from others (`shareFreeBusy` in their settings); they then come back
 * `hidden`, with no zone, working hours or blocks, and suggestions don't
 * wait for them.
 */

export interface Interval {
  start: Date;
  end: Date;
}

export interface PersonFreeBusy {
  sub: string;
  username: string;
  hidden: boolean;
  timeZone: string | null;
  workingHours: ViewSettings["workingHours"] | null;
  busy: Interval[] | null;
}

export interface FreeBusyAnswer {
  people: PersonFreeBusy[];
  suggestions: Interval[];
}

export interface FreeBusy {
  /**
   * The free/busy of the asking User and of the Users named by
   * `usernames` (Users Calendar doesn't know are left out) over `range`,
   * and up to `MAX_SUGGESTIONS` slots of `durationMs` in it, not yet begun,
   * that everyone whose free/busy is visible has free within their working
   * hours.
   */
  lookup(user: User, usernames: string[], range: Interval, durationMs: number): Promise<FreeBusyAnswer>;
}

/** How far apart suggested starts are: every half hour. */
export const SUGGESTION_STEP_MS = 30 * 60 * 1000;
export const MAX_SUGGESTIONS = 20;

/** Sorts and merges intervals that overlap or touch. */
export function mergeIntervals(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start.getTime() <= last.end.getTime()) {
      if (i.end > last.end) last.end = i.end;
    } else out.push({ start: i.start, end: i.end });
  }
  return out;
}

/**
 * The busy blocks of `records` (a User's events) within `range`, all-day
 * events covering their dates in `timeZone` (the User's).
 */
export function busyBlocks(records: readonly EventRecord[], range: Interval, timeZone: string): Interval[] {
  const blocks: Interval[] = [];
  for (const o of expandOccurrences(records, { ...range, timeZone })) {
    if (o.showAs !== "busy") continue;
    const start = o.allDay ? startOfDateIn(o.start, timeZone) : o.start;
    const end = o.allDay ? startOfDateIn(o.end, timeZone) : o.end;
    const clipped = { start: start < range.start ? range.start : start, end: end > range.end ? range.end : end };
    if (clipped.start < clipped.end) blocks.push(clipped);
  }
  return mergeIntervals(blocks);
}

/** Whether `[start, end)` lies within one stretch of working hours on `zone`'s wall clock. */
export function withinWorkingHours(start: Date, end: Date, zone: string, hours: ViewSettings["workingHours"]): boolean {
  const wallStart = wallTime(start, zone);
  const day = Math.floor(wallStart / DAY_MS) * DAY_MS;
  if (!hours.days.includes(new Date(day).getUTCDay())) return false;
  const from = day + minutesOf(hours.start) * 60_000;
  const to = day + minutesOf(hours.end) * 60_000;
  return wallStart >= from && wallTime(end, zone) <= to && end > start;
}

/**
 * Slots of `durationMs` in `range` starting on the half hour, not before
 * `now`, free for every one of `people` and within their working hours;
 * at most `MAX_SUGGESTIONS`, earliest first.
 */
export function suggestSlots(input: {
  range: Interval;
  durationMs: number;
  now: Date;
  people: { timeZone: string; workingHours: ViewSettings["workingHours"]; busy: Interval[] }[];
}): Interval[] {
  const { range, durationMs, now, people } = input;
  const earliest = Math.max(range.start.getTime(), now.getTime());
  const out: Interval[] = [];
  for (let s = Math.ceil(earliest / SUGGESTION_STEP_MS) * SUGGESTION_STEP_MS; s + durationMs <= range.end.getTime(); s += SUGGESTION_STEP_MS) {
    const start = new Date(s);
    const end = new Date(s + durationMs);
    const fits = people.every(
      (p) => withinWorkingHours(start, end, p.timeZone, p.workingHours) && p.busy.every((b) => b.end <= start || b.start >= end),
    );
    if (fits) out.push({ start, end });
    if (out.length === MAX_SUGGESTIONS) break;
  }
  return out;
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
}

/**
 * The events that may take time in `range` among `calendarIds` and, with
 * `invitedSub`, that User's invitations they haven't declined, ready for
 * `busyBlocks`. Booking pages (`src/booking-pages.ts`) use it too.
 */
export async function eventRecords(
  db: NodePgDatabase,
  of: { calendarIds: string[]; invitedSub?: string },
  range: Interval,
): Promise<EventRecord[]> {
  const invited = of.invitedSub
    ? await db
        .select({ id: eventGuests.eventId })
        .from(eventGuests)
        .where(and(eq(eventGuests.sub, of.invitedSub), ne(eventGuests.response, "declined")))
    : [];
  const theirs = [
    ...(of.calendarIds.length > 0 ? [inArray(events.calendarId, of.calendarIds)] : []),
    ...(invited.length > 0 ? [inArray(events.id, invited.map((e) => e.id))] : []),
  ];
  if (theirs.length === 0) return [];
  // As in `occurrences` (src/events.ts): a day either side for all-day
  // events, and every repeating one.
  const rows = await db
    .select()
    .from(events)
    .where(
      and(
        or(...theirs),
        or(
          and(isNull(events.rrule), lt(events.startsAt, new Date(range.end.getTime() + DAY_MS)), gt(events.endsAt, new Date(range.start.getTime() - DAY_MS))),
          isNotNull(events.rrule),
        ),
      ),
    );
  const repeating = rows.filter((r) => r.rrule).map((r) => r.id);
  const exceptions = new Map<string, EventException[]>();
  if (repeating.length > 0) {
    for (const row of await db.select().from(eventExceptions).where(inArray(eventExceptions.eventId, repeating))) {
      const list = exceptions.get(row.eventId) ?? [];
      list.push({ originalStart: row.originalStart, cancelled: row.cancelled, changes: fromJson(row.changes) });
      exceptions.set(row.eventId, list);
    }
  }
  return rows.map((row) => ({ ...toMaster(row), exceptions: exceptions.get(row.id) ?? [] }));
}

export function createFreeBusy(db: NodePgDatabase, clock: Clock, settings: Settings): FreeBusy {
  /** The User's events that may take time in `range`: their own calendars' and the invitations they haven't declined. */
  async function recordsOf(sub: string, range: Interval): Promise<EventRecord[]> {
    const owned = await db.select({ id: calendars.id }).from(calendars).where(eq(calendars.ownerSub, sub));
    return eventRecords(db, { calendarIds: owned.map((c) => c.id), invitedSub: sub }, range);
  }

  return {
    async lookup(user, usernames, range, durationMs) {
      const others = usernames.length > 0 ? await db.select().from(users).where(inArray(users.username, usernames)) : [];
      const asked = [{ sub: user.sub, username: user.username, timeZone: user.timeZone }, ...others.filter((u) => u.sub !== user.sub)];
      const people: PersonFreeBusy[] = [];
      const constraints: Parameters<typeof suggestSlots>[0]["people"] = [];
      for (const person of asked) {
        const own = await settings.get({ sub: person.sub });
        const self = person.sub === user.sub;
        if (!self && !own.shareFreeBusy) {
          people.push({ sub: person.sub, username: person.username, hidden: true, timeZone: null, workingHours: null, busy: null });
          continue;
        }
        const timeZone = person.timeZone ?? "UTC";
        const busy = busyBlocks(await recordsOf(person.sub, range), range, timeZone);
        people.push({ sub: person.sub, username: person.username, hidden: false, timeZone, workingHours: own.workingHours, busy });
        constraints.push({ timeZone, workingHours: own.workingHours, busy });
      }
      return { people, suggestions: suggestSlots({ range, durationMs, now: clock.now(), people: constraints }) };
    },
  };
}

import { isStartOf, starts, type EventException, type EventRecord, type OccurrenceFields } from "./occurrences.ts";
import { formatRule, parseRule } from "./recurrence.ts";
import { DAY_MS, formatDate, instantAt, wallTime } from "./time.ts";

/**
 * Changing events, and repeating ones by scope: one occurrence ("this"),
 * it and every later one ("following": the series is split in two at it)
 * or the whole series ("all"). Pure: `src/events.ts` loads and stores.
 */

/** An event as stored, without who created it. */
export type Master = Omit<EventRecord, "exceptions"> & {
  description: string;
  /** Out of office (see `src/away.ts`): what invitations during it are declined with. */
  declineMessage: string;
  /** Focus time: whether it holds back the owner's pushes. */
  silenceNotifications: boolean;
};

/** An event and the exceptions to its series. */
export interface Stored {
  master: Master;
  exceptions: EventException[];
}

/**
 * Changes to an event. `start` and `end` of an all-day event are dates
 * (00:00 UTC, see `EventRecord`); `dates` says which of the given times
 * were written as dates, which must match whether the edited event is
 * all-day (checked by `applyChanges`).
 */
export type Changes = Partial<Omit<Master, "id">> & {
  dates?: { start?: boolean; end?: boolean };
  /**
   * Replaces a series' exceptions wholesale (putting a series back as it
   * was, for undo); ones its rule doesn't give are dropped.
   */
  exceptions?: EventException[];
};

const OCCURRENCE_FIELDS: readonly (keyof OccurrenceFields)[] = [
  "title",
  "allDay",
  "start",
  "end",
  "timeZone",
  "endTimeZone",
  "location",
  "description",
  "showAs",
  "visibility",
];
const TIME_FIELDS = ["start", "end", "allDay", "timeZone", "endTimeZone"] as const;

/**
 * The event after `changes`, or null if the result is invalid: it ends
 * before it starts, a time is written as a date on a timed event (or the
 * other way round), or it switches between all-day and timed without
 * both new times.
 */
export function applyChanges<E extends Omit<Master, "id">>(current: E, changes: Changes): E | null {
  const { dates, exceptions: _exceptions, ...fields } = changes;
  const next = { ...current, ...fields };
  if (next.allDay !== current.allDay && (!changes.start || !changes.end)) return null;
  for (const field of ["start", "end"] as const) {
    if (changes[field] && dates?.[field] !== next.allDay) return null;
  }
  return next.end > next.start ? next : null;
}

function same(a: unknown, b: unknown): boolean {
  return a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
}

/** A time on the event's wall clock (an all-day date is its own wall time). */
function wallOf(time: Date, allDay: boolean, zone: string): number {
  return allDay ? time.getTime() : wallTime(time, zone);
}

function fromWall(wall: number, allDay: boolean, zone: string): Date {
  return allDay ? new Date(wall) : instantAt(wall, zone);
}

function durationOf(master: Master): number {
  return master.end.getTime() - master.start.getTime();
}

/**
 * The occurrence of a repeating event that its rule starts at
 * `originalStart`, with its exception applied; null if the rule gives no
 * such start or that occurrence was cancelled.
 */
export function occurrenceAt(stored: Stored, originalStart: Date): (Master & { originalStart: Date }) | null {
  const { master } = stored;
  if (!master.rrule || !isStartOf(master, originalStart)) return null;
  const exception = stored.exceptions.find((e) => same(e.originalStart, originalStart));
  if (exception?.cancelled) return null;
  return {
    ...master,
    start: originalStart,
    end: new Date(originalStart.getTime() + durationOf(master)),
    ...exception?.changes,
    originalStart,
  };
}

/** Changes just one occurrence; null if the result is invalid. */
export function editOccurrence(stored: Stored, originalStart: Date, changes: Changes): Stored | null {
  // The rule, the calendar and the exceptions belong to the whole series.
  if (changes.rrule !== undefined || changes.exceptions !== undefined) return null;
  if (changes.calendarId !== undefined && changes.calendarId !== stored.master.calendarId) return null;
  const shown = occurrenceAt(stored, originalStart);
  const next = shown && applyChanges(shown, changes);
  if (!next) return null;
  const natural: Master = { ...stored.master, start: originalStart, end: new Date(originalStart.getTime() + durationOf(stored.master)) };
  const differs: Partial<OccurrenceFields> = {};
  for (const field of OCCURRENCE_FIELDS) {
    if (!same(next[field], natural[field])) (differs as Record<string, unknown>)[field] = next[field];
  }
  const others = stored.exceptions.filter((e) => !same(e.originalStart, originalStart));
  const exception = Object.keys(differs).length > 0 ? [{ originalStart, cancelled: false, changes: differs }] : [];
  return { master: stored.master, exceptions: [...others, ...exception] };
}

/** Cancels one occurrence (an EXDATE). */
export function cancelOccurrence(stored: Stored, originalStart: Date): Stored {
  const others = stored.exceptions.filter((e) => !same(e.originalStart, originalStart));
  return { master: stored.master, exceptions: [...others, { originalStart, cancelled: true, changes: {} }] };
}

/**
 * Changes a whole event or series. With `originalStart`, the changes are as
 * seen from that occurrence: moving it moves every occurrence by the same
 * wall-clock amount (a weekly rule's weekdays along with it), and its own
 * exception loses what was changed. Changing the rule or between all-day
 * and timed drops every exception; other exceptions move along. Null if
 * the result is invalid.
 */
export function editSeries(stored: Stored, changes: Changes, originalStart?: Date): Stored | null {
  const { master } = stored;
  const reference = originalStart ?? master.start;
  const view = originalStart ? occurrenceAt(stored, originalStart) : master;
  if (!view) return null;
  // Fields given as they already are change nothing (a form sends them all).
  const effective: Changes = {};
  for (const [key, value] of Object.entries(changes)) {
    if (key !== "dates" && key !== "exceptions" && !same(value, (view as Record<string, unknown>)[key])) {
      (effective as Record<string, unknown>)[key] = value;
    }
  }
  if (effective.start) effective.dates = { ...effective.dates, start: changes.dates?.start };
  if (effective.end) effective.dates = { ...effective.dates, end: changes.dates?.end };
  const shown = applyChanges(view, effective);
  if (!shown) return null;

  const { start: _s, end: _e, dates: _d, ...fields } = effective;
  let next: Master = { ...master, ...fields };
  let delta = 0;
  if (TIME_FIELDS.some((f) => effective[f] !== undefined)) {
    const occurrenceStart = effective.start ?? reference;
    const occurrenceEnd = effective.end ?? new Date(occurrenceStart.getTime() + view.end.getTime() - view.start.getTime());
    if (occurrenceEnd <= occurrenceStart) return null;
    delta = wallOf(occurrenceStart, next.allDay, next.timeZone) - wallOf(reference, master.allDay, master.timeZone);
    const start = same(reference, master.start)
      ? occurrenceStart
      : fromWall(wallOf(master.start, master.allDay, master.timeZone) + delta, next.allDay, next.timeZone);
    next = { ...next, start, end: new Date(start.getTime() + occurrenceEnd.getTime() - occurrenceStart.getTime()) };
    next.rrule = effective.rrule === undefined ? followWeekdays(master, next) : next.rrule;
  }

  if (changes.exceptions) {
    return { master: next, exceptions: next.rrule ? changes.exceptions.filter((e) => isStartOf(next, e.originalStart)) : [] };
  }
  if (!next.rrule || effective.rrule !== undefined || next.allDay !== master.allDay) return { master: next, exceptions: [] };
  const exceptions: EventException[] = [];
  for (const exception of stored.exceptions) {
    let { changes: own } = exception;
    if (originalStart && same(exception.originalStart, originalStart)) {
      own = Object.fromEntries(
        Object.entries(own).filter(([key]) => !(key in effective) && !(delta !== 0 && (TIME_FIELDS as readonly string[]).includes(key))),
      );
      if (!exception.cancelled && Object.keys(own).length === 0) continue;
    }
    const moved = fromWall(wallOf(exception.originalStart, master.allDay, master.timeZone) + delta, next.allDay, next.timeZone);
    // An occurrence the moved rule no longer has (a month too short) is dropped.
    if (isStartOf(next, moved)) exceptions.push({ ...exception, originalStart: moved, changes: own });
  }
  return { master: next, exceptions };
}

/** A weekly rule's weekdays, moved by as many days as the series' start moved. */
function followWeekdays(before: Master, after: Master): string | null {
  const rule = after.rrule ? parseRule(after.rrule) : null;
  if (!rule || rule.freq !== "WEEKLY" || !rule.byDay) return after.rrule;
  const dayOf = (m: Master) => Math.floor(wallOf(m.start, m.allDay, m.timeZone) / DAY_MS);
  const shift = dayOf(after) - dayOf(before);
  if (shift === 0) return after.rrule;
  return formatRule({ ...rule, byDay: rule.byDay.map((d) => ({ n: d.n, day: (((d.day + shift) % 7) + 7) % 7 })) });
}

/**
 * Splits a series at one of its occurrences (not the first): the series
 * before it ends just before it, and a new series (without an id yet)
 * starts there with the rest of the occurrences, their exceptions and, for
 * a counted rule, the rest of the count.
 */
export function splitSeries(stored: Stored, originalStart: Date): { before: Stored; after: Stored } {
  const { master } = stored;
  const rule = parseRule(master.rrule)!;
  let earlier = 0;
  for (const start of starts(master, originalStart)) if (start < originalStart) earlier++;
  const until = master.allDay
    ? { date: formatDate(new Date(originalStart.getTime() - DAY_MS)) }
    : { instant: new Date(originalStart.getTime() - 1000) };
  const before: Master = { ...master, rrule: formatRule({ ...rule, count: undefined, until }) };
  const after: Master = {
    ...master,
    id: "",
    start: originalStart,
    end: new Date(originalStart.getTime() + durationOf(master)),
    rrule: formatRule(rule.count === undefined ? rule : { ...rule, count: rule.count - earlier }),
  };
  return {
    before: { master: before, exceptions: stored.exceptions.filter((e) => e.originalStart < originalStart) },
    after: { master: after, exceptions: stored.exceptions.filter((e) => e.originalStart >= originalStart) },
  };
}

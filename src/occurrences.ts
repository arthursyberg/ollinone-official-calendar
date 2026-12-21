import type { EventKind } from "./away.ts";
import { parseRule, seriesStarts } from "./recurrence.ts";
import { DAY_MS, startOfDateIn } from "./time.ts";

/**
 * Expanding stored events into the occurrences a view shows for a range.
 *
 * This is the one pure function every view and free/busy go through. A
 * one-off event has one occurrence; a repeating event (an RRULE, see
 * `src/recurrence.ts`) has one per start of its rule, worked out on the
 * wall clock of its zone so daylight-saving changes keep its local time,
 * minus cancelled ones and with changed ones (overrides) applied.
 */

/** The stored event, as expansion needs it. */
export interface EventRecord {
  id: string;
  calendarId: string;
  title: string;
  /**
   * An all-day event covers whole dates wherever it's viewed: `start` is
   * its first date and `end` the date after its last, each as 00:00 UTC.
   */
  allDay: boolean;
  /** For a repeating event, the first occurrence's. */
  start: Date;
  end: Date;
  /** The IANA zone the event was written in; a repeating event repeats on its wall clock. */
  timeZone: string;
  /** The IANA zone its end was written in; usually `timeZone`. */
  endTimeZone: string;
  location: string;
  showAs: "busy" | "free";
  visibility: "default" | "public" | "private";
  /** The RRULE of a repeating event, null for a one-off. */
  rrule: string | null;
  /** An ordinary event, or the calendar owner's out of office or focus time (see `src/away.ts`). */
  kind: EventKind;
  /** Cancelled and changed occurrences of a repeating event. */
  exceptions?: readonly EventException[];
}

/** The fields one occurrence of a series may change. */
export type OccurrenceFields = Pick<
  EventRecord,
  "title" | "allDay" | "start" | "end" | "timeZone" | "endTimeZone" | "location" | "showAs" | "visibility"
> & { description: string };

/**
 * One occurrence of a series cancelled or changed, named by its original
 * start (as the rule generates it). `changes` holds only what differs from
 * the series, so later changes to the series show through the rest.
 */
export interface EventException {
  originalStart: Date;
  cancelled: boolean;
  changes: Partial<OccurrenceFields>;
}

/** A half-open range `[start, end)` and the zone it is viewed in. */
export interface OccurrenceRange {
  start: Date;
  end: Date;
  timeZone: string;
}

/**
 * One time an event happens, as the API returns it. For an all-day one
 * `start` and `end` are dates (00:00 UTC), as on the event.
 */
export interface Occurrence {
  eventId: string;
  calendarId: string;
  title: string;
  allDay: boolean;
  start: Date;
  end: Date;
  timeZone: string;
  endTimeZone: string;
  location: string;
  showAs: "busy" | "free";
  visibility: "default" | "public" | "private";
  kind: EventKind;
  /** For an occurrence of a repeating event: the start the rule gave it, which names it in edits. */
  originalStart?: Date;
  /** Set when the User may see only that the time is busy (sharing); title, location and eventId are blank. */
  busyOnly?: true;
  /** Set when the User is invited (a guest): shown on their default calendar, with their answer. */
  invitation?: { response: "needsAction" | "accepted" | "declined" | "tentative" };
}

/**
 * The occurrences of `events` that overlap `range` (touching an edge isn't
 * overlapping). All-day events count from the start of their first date to
 * the start of the date after their last in the range's zone. In start
 * order (all-day first on a tie), then end order, then event id.
 */
export function expandOccurrences(events: readonly EventRecord[], range: OccurrenceRange): Occurrence[] {
  const found: { occurrence: Occurrence; start: number; end: number }[] = [];
  function consider(occurrence: Occurrence) {
    const start = occurrence.allDay ? startOfDateIn(occurrence.start, range.timeZone) : occurrence.start;
    const end = occurrence.allDay ? startOfDateIn(occurrence.end, range.timeZone) : occurrence.end;
    if (start < range.end && end > range.start) found.push({ occurrence, start: start.getTime(), end: end.getTime() });
  }
  for (const event of events) {
    if (!event.rrule) {
      consider(base(event, event.start));
      continue;
    }
    const changed = new Map((event.exceptions ?? []).map((e) => [e.originalStart.getTime(), e]));
    // Occurrences whose start the rule gives; all-day dates may begin up to
    // a day before or after 00:00 UTC in the range's zone.
    const duration = event.end.getTime() - event.start.getTime();
    const earliest = range.start.getTime() - duration - DAY_MS;
    for (const start of starts(event, new Date(range.end.getTime() + DAY_MS))) {
      if (start.getTime() <= earliest || changed.has(start.getTime())) continue;
      consider(base(event, start));
    }
    // Changed occurrences may have moved anywhere: each is checked on its own.
    for (const exception of changed.values()) {
      if (!exception.cancelled) consider(applyException(event, exception));
    }
  }
  return found
    .sort(
      (a, b) =>
        a.start - b.start ||
        Number(b.occurrence.allDay) - Number(a.occurrence.allDay) ||
        a.end - b.end ||
        (a.occurrence.eventId < b.occurrence.eventId ? -1 : a.occurrence.eventId > b.occurrence.eventId ? 1 : 0) ||
        (a.occurrence.originalStart?.getTime() ?? 0) - (b.occurrence.originalStart?.getTime() ?? 0),
    )
    .map((f) => f.occurrence);
}

/** The starts the rule of a repeating event gives, up to `limit` (none for a one-off or an unreadable rule). */
export function starts(event: Pick<EventRecord, "start" | "allDay" | "timeZone" | "rrule">, limit: Date): Generator<Date> | Date[] {
  const rule = event.rrule ? parseRule(event.rrule) : null;
  if (!rule) return [];
  return seriesStarts({ start: event.start, allDay: event.allDay, timeZone: event.timeZone, rule }, limit);
}

/** Whether the rule of a repeating event gives a start at `originalStart`. */
export function isStartOf(event: Pick<EventRecord, "start" | "allDay" | "timeZone" | "rrule">, originalStart: Date): boolean {
  for (const start of starts(event, originalStart)) {
    if (start.getTime() === originalStart.getTime()) return true;
  }
  return false;
}

/** The series' occurrence at a start its rule gives, before any exception. */
function base(event: EventRecord, start: Date): Occurrence {
  return {
    eventId: event.id,
    calendarId: event.calendarId,
    title: event.title,
    allDay: event.allDay,
    start,
    end: new Date(start.getTime() + event.end.getTime() - event.start.getTime()),
    timeZone: event.timeZone,
    endTimeZone: event.endTimeZone,
    location: event.location,
    showAs: event.showAs,
    visibility: event.visibility,
    kind: event.kind,
    ...(event.rrule ? { originalStart: start } : {}),
  };
}

/** The occurrence a changed exception makes. */
function applyException(event: EventRecord, exception: EventException): Occurrence {
  const { description: _description, ...changes } = exception.changes;
  return { ...base(event, exception.originalStart), ...changes };
}

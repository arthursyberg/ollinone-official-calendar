import { startOfDateIn } from "./time.ts";

/**
 * Expanding stored events into the occurrences a view shows for a range.
 *
 * This is the one pure function every view and free/busy go through. Today
 * each event has exactly one occurrence; recurrence (RRULE, EXDATEs,
 * overrides, DST) extends `expandOccurrences` without changing its callers.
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
  start: Date;
  end: Date;
  /** The IANA zone the event was written in. */
  timeZone: string;
  /** The IANA zone its end was written in; usually `timeZone`. */
  endTimeZone: string;
  location: string;
  showAs: "busy" | "free";
  visibility: "default" | "public" | "private";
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
  /** Set when the User may see only that the time is busy (sharing); title, location and eventId are blank. */
  busyOnly?: true;
}

/**
 * The occurrences of `events` that overlap `range` (touching an edge isn't
 * overlapping). All-day events count from the start of their first date to
 * the start of the date after their last in the range's zone. In start
 * order (all-day first on a tie), then end order, then event id.
 */
export function expandOccurrences(events: readonly EventRecord[], range: OccurrenceRange): Occurrence[] {
  const found: { occurrence: Occurrence; start: number; end: number }[] = [];
  for (const event of events) {
    const start = event.allDay ? startOfDateIn(event.start, range.timeZone) : event.start;
    const end = event.allDay ? startOfDateIn(event.end, range.timeZone) : event.end;
    if (start < range.end && end > range.start) {
      found.push({
        start: start.getTime(),
        end: end.getTime(),
        occurrence: {
          eventId: event.id,
          calendarId: event.calendarId,
          title: event.title,
          allDay: event.allDay,
          start: event.start,
          end: event.end,
          timeZone: event.timeZone,
          endTimeZone: event.endTimeZone,
          location: event.location,
          showAs: event.showAs,
          visibility: event.visibility,
        },
      });
    }
  }
  return found
    .sort(
      (a, b) =>
        a.start - b.start ||
        Number(b.occurrence.allDay) - Number(a.occurrence.allDay) ||
        a.end - b.end ||
        (a.occurrence.eventId < b.occurrence.eventId ? -1 : a.occurrence.eventId > b.occurrence.eventId ? 1 : 0),
    )
    .map((f) => f.occurrence);
}

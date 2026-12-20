/**
 * Expanding stored events into the occurrences a view shows for a range.
 *
 * This is the one pure function every view and free/busy go through. Today
 * each event has exactly one occurrence; recurrence (RRULE, EXDATEs,
 * overrides, DST, all-day dates) extends `expandOccurrences` without
 * changing its callers.
 */

/** The stored event, as expansion needs it. */
export interface EventRecord {
  id: string;
  calendarId: string;
  title: string;
  start: Date;
  end: Date;
  /** The IANA zone the event was written in. */
  timeZone: string;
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

/** One time an event happens, as the API returns it. */
export interface Occurrence {
  eventId: string;
  calendarId: string;
  title: string;
  start: Date;
  end: Date;
  timeZone: string;
  location: string;
  showAs: "busy" | "free";
  visibility: "default" | "public" | "private";
  /** Set when the User may see only that the time is busy (sharing); title, location and eventId are blank. */
  busyOnly?: true;
}

/**
 * The occurrences of `events` that overlap `range` (touching an edge isn't
 * overlapping), in start order, then end order, then event id.
 */
export function expandOccurrences(events: readonly EventRecord[], range: OccurrenceRange): Occurrence[] {
  const out: Occurrence[] = [];
  for (const event of events) {
    if (event.start < range.end && event.end > range.start) {
      out.push({
        eventId: event.id,
        calendarId: event.calendarId,
        title: event.title,
        start: event.start,
        end: event.end,
        timeZone: event.timeZone,
        location: event.location,
        showAs: event.showAs,
        visibility: event.visibility,
      });
    }
  }
  return out.sort(
    (a, b) =>
      a.start.getTime() - b.start.getTime() ||
      a.end.getTime() - b.end.getTime() ||
      (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0),
  );
}

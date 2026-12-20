/**
 * All-day and multi-day events laid out as bars across a run of days (a
 * week view's all-day row; a month view's week rows can use the same).
 * All-day events cover their dates as written, whatever the zone; timed
 * events of 24 hours or more cover the local dates they touch.
 */
import type { Occurrence } from "./api.ts";
import { addDays, addDaysToIso, isoDate } from "./dates.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Shown as a bar rather than in the hourly grid: all-day, or 24 hours or more. */
export function isBanner(o: Occurrence): boolean {
  return o.allDay || new Date(o.end).getTime() - new Date(o.start).getTime() >= DAY_MS;
}

/** The local dates an occurrence covers: `[from, until]`, both included. */
export function datesOf(o: Occurrence): { from: string; until: string } {
  if (o.allDay) return { from: o.start, until: addDaysToIso(o.end, -1) };
  return { from: isoDate(new Date(o.start)), until: isoDate(new Date(new Date(o.end).getTime() - 1)) };
}

/** Whether `o` happens on the local day that starts at `day` (for lists of days: month, agenda, year). */
export function occursOn(o: Occurrence, day: Date): boolean {
  if (o.allDay) {
    const date = isoDate(day);
    return o.start <= date && date < o.end;
  }
  return new Date(o.start) < addDays(day, 1) && new Date(o.end) > day;
}

/** All-day events first, then by start: the order lists of a day's events use. */
export function byStart(a: Occurrence, b: Occurrence): number {
  return Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start);
}

export interface Bar {
  occurrence: Occurrence;
  /** Index into the days of the first and last day it covers there. */
  first: number;
  last: number;
  /** Which line of the row it sits on (0 is the top); bars on one line don't overlap. */
  line: number;
  /** Every date it covers, even outside these days. */
  from: string;
  until: string;
}

/**
 * Bars for the occurrences that touch `dates` (consecutive `YYYY-MM-DD`),
 * each on the highest line free across its days: earlier first, then
 * longer first.
 */
export function allDayBars(occurrences: readonly Occurrence[], dates: readonly string[]): Bar[] {
  const placed = occurrences
    .map((occurrence) => {
      const { from, until } = datesOf(occurrence);
      const first = dates.findIndex((d) => d >= from);
      const last = dates.findLastIndex((d) => d <= until);
      return { occurrence, from, until, first, last };
    })
    .filter((b) => b.first !== -1 && b.last !== -1 && b.first <= b.last)
    .sort((a, b) => a.first - b.first || b.last - b.first - (a.last - a.first));
  const lineEnds: number[] = [];
  return placed.map((b) => {
    let line = lineEnds.findIndex((end) => end < b.first);
    if (line === -1) line = lineEnds.length;
    lineEnds[line] = b.last;
    return { ...b, line };
  });
}

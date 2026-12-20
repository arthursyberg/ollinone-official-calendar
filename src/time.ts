/**
 * Parsing the times and zones the API accepts. Zones come from the
 * runtime's ICU/IANA data, kept current by image updates.
 */

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/i;
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+)*$/;

/**
 * An RFC 3339 date-time with an explicit offset (`Z` or `±hh:mm`), as a
 * Date; null for anything else, including local times without an offset.
 */
export function parseInstant(value: unknown): Date | null {
  if (typeof value !== "string" || !INSTANT.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * The canonical name of an IANA time zone (`utc` → `UTC`), or null if the
 * runtime doesn't know it. Offsets like `+02:00` are not zones.
 */
export function canonicalTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || !ZONE_NAME.test(value)) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A calendar date `YYYY-MM-DD` (as all-day events are written), as 00:00
 * UTC of that date; null for anything else, including dates that don't
 * exist (`2026-02-30`).
 */
export function parseDate(value: unknown): Date | null {
  const match = typeof value === "string" ? DATE.exec(value) : null;
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return formatDate(date) === value ? date : null;
}

/** `YYYY-MM-DD` of a date held as 00:00 UTC (the inverse of `parseDate`). */
export function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const offsetFormats = new Map<string, Intl.DateTimeFormat>();

/** How far `zone`'s wall clock is ahead of UTC at `instant`, in milliseconds. */
function offsetAt(instant: number, zone: string): number {
  let format = offsetFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    offsetFormats.set(zone, format);
  }
  const parts: Record<string, number> = {};
  for (const p of format.formatToParts(instant)) parts[p.type] = Number(p.value);
  const wall = Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
  return wall - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant the date held as 00:00 UTC begins in `zone`. Where a
 * daylight-saving change skips midnight, the day begins when the clock
 * jumps.
 */
export function startOfDateIn(date: Date, zone: string): Date {
  const wall = date.getTime();
  const guess = wall - offsetAt(wall, zone);
  const offset = offsetAt(guess, zone);
  return new Date(wall - offset === guess ? guess : Math.max(guess, wall - offset));
}

/**
 * The wall clock of `zone` at `instant`, as milliseconds since the epoch
 * read as if that wall clock were UTC (so date arithmetic on it has no
 * daylight-saving changes).
 */
export function wallTime(instant: Date, zone: string): number {
  return instant.getTime() + offsetAt(instant.getTime(), zone);
}

/**
 * The instant `zone`'s wall clock reads `wall` (as from `wallTime`), the
 * way iCalendar resolves local times: a time that happens twice (the
 * clocks go back) is the first of the two, and a time that is skipped (the
 * clocks go forward) is read with the offset from before the change, so
 * 02:30 on a night that jumps from 02:00 to 03:00 is 03:30.
 */
export function instantAt(wall: number, zone: string): Date {
  const before = offsetAt(wall - DAY_MS / 2, zone);
  const after = offsetAt(wall + DAY_MS / 2, zone);
  const valid = [wall - before, wall - after].filter((t) => t + offsetAt(t, zone) === wall);
  return new Date(valid.length > 0 ? Math.min(...valid) : wall - before);
}

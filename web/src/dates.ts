/**
 * Date helpers for the views. Everything shows in one time zone, the
 * User's (`setTimeZone`, from their setting; the browser's until then), not
 * the browser's: a `Date` here is always an instant, and "local" below
 * means the wall clock in that zone. Days of the week count as `Date#getDay`
 * does: 0 is Sunday. Use these rather than `Date`'s local methods or
 * `toLocale*` without `timeZone`, which follow the browser's zone.
 */

export const MINUTES_PER_DAY = 24 * 60;

let zone = browserTimeZone();

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Shows everything in `timeZone` from now on (an IANA zone). */
export function setTimeZone(timeZone: string): void {
  zone = timeZone;
}

export function currentTimeZone(): string {
  return zone;
}

/** Every IANA zone the browser knows, for pickers (always including `extra`). */
export function timeZones(...extra: string[]): string[] {
  const known = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  return [...new Set([...known, "UTC", ...extra])].sort();
}

interface Wall {
  year: number;
  /** 1–12. */
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formats = new Map<string, Intl.DateTimeFormat>();

/** The wall clock in `timeZone` at `date`. */
function wall(date: Date, timeZone = zone): Wall {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(timeZone, format);
  }
  const parts: Record<string, number> = {};
  for (const p of format.formatToParts(date)) parts[p.type] = Number(p.value);
  return { year: parts.year!, month: parts.month!, day: parts.day!, hour: parts.hour!, minute: parts.minute! };
}

/** How far `timeZone`'s clock is ahead of UTC at `instant` (ms). */
function offsetAt(instant: number, timeZone: string): number {
  const w = wall(new Date(instant), timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute) - Math.floor(instant / 60_000) * 60_000;
}

/**
 * The instant a wall-clock time happens in `timeZone`. Fields may overflow
 * (day 32 is next month). A time skipped by a daylight-saving change
 * happens when the clock jumps.
 */
function fromWall(year: number, month: number, day: number, hour = 0, minute = 0, timeZone = zone): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  const guess = target - offsetAt(target, timeZone);
  const offset = offsetAt(guess, timeZone);
  return new Date(target - offset === guess ? guess : Math.max(guess, target - offset));
}

export function startOfDay(date: Date): Date {
  const w = wall(date);
  return fromWall(w.year, w.month, w.day);
}

/** The same wall time `days` later. */
export function addDays(date: Date, days: number): Date {
  const w = wall(date);
  return fromWall(w.year, w.month, w.day + days, w.hour, w.minute);
}

/** `days` later on the calendar, then `minutes` later on the clock (wall time; either may be negative). */
export function shiftWall(date: Date, days: number, minutes: number): Date {
  const w = wall(date);
  return fromWall(w.year, w.month, w.day + days, w.hour, w.minute + minutes);
}

/** 00:00 on the first day of the week holding `date`; weeks start on `weekStart` (0 is Sunday, 1 Monday). */
export function startOfWeek(date: Date, weekStart = 1): Date {
  const w = wall(date);
  return fromWall(w.year, w.month, w.day - ((dayOfWeek(date) - weekStart + 7) % 7));
}

/** Local midnight of `day` (1–31) in month `month` (0 is January, overflow rolls on) of `year`. */
export function dateOn(year: number, month: number, day = 1): Date {
  return fromWall(year, month + 1, day);
}

export function startOfMonth(date: Date): Date {
  const w = wall(date);
  return fromWall(w.year, w.month, 1);
}

/** The same day `months` later, clamped to the month's last day (31 January + 1 → 28 February). */
export function addMonths(date: Date, months: number): Date {
  const w = wall(date);
  const first = new Date(Date.UTC(w.year, w.month - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return fromWall(first.getUTCFullYear(), first.getUTCMonth() + 1, Math.min(w.day, last));
}

/** The local day of the week, as `Date#getDay` counts: 0 is Sunday. */
export function dayOfWeek(date: Date): number {
  const w = wall(date);
  return new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay();
}

/** The local month, 0 for January. */
export function monthOf(date: Date): number {
  return wall(date).month - 1;
}

export function yearOf(date: Date): number {
  return wall(date).year;
}

/** Saturday or Sunday. */
export function isWeekend(date: Date): boolean {
  const day = dayOfWeek(date);
  return day === 0 || day === 6;
}

/** The name of a day of the week (0 is Sunday), in the browser's language. */
export function weekdayName(day: number, style: "long" | "short" | "narrow" = "long"): string {
  // 4 January 2026 is a Sunday.
  return new Date(Date.UTC(2026, 0, 4 + day, 12)).toLocaleDateString(undefined, { weekday: style, timeZone: "UTC" });
}

/** A time as the clock shows it in another zone. */
export function formatTimeIn(date: Date, timeZone: string): string {
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone });
}

/** The zone's short name at `date` (`CEST`, `GMT-4`). */
export function zoneAbbreviation(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat(undefined, { timeZone, timeZoneName: "short" }).formatToParts(date);
  return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
}

/** `YYYY-MM-DD` of the local date. */
export function isoDate(date: Date): string {
  const w = wall(date);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/** Local midnight of `YYYY-MM-DD`, or null. */
export function parseIsoDate(value: string | null): Date | null {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = fromWall(Number(match[1]), Number(match[2]), Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `YYYY-MM-DD` `days` after another (calendar arithmetic, no zone). */
export function addDaysToIso(value: string, days: number): string {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** The value of an `<input type="datetime-local">` for the wall time in `timeZone`. */
export function toLocalInput(date: Date, timeZone = zone): string {
  const w = wall(date, timeZone);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}`;
}

/** The instant an `<input type="datetime-local">` value means in `timeZone`, or null. */
export function fromLocalInput(value: string, timeZone = zone): Date | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!match) return null;
  const [, y, mo, d, h, mi] = match.map(Number);
  const date = fromWall(y!, mo!, d!, h!, mi!, timeZone);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Minutes since local midnight of `day`, clamped to the day. */
export function minutesInto(day: Date, time: Date): number {
  const start = startOfDay(day);
  if (time <= start) return 0;
  if (time >= addDays(start, 1)) return MINUTES_PER_DAY;
  const w = wall(time);
  return w.hour * 60 + w.minute;
}

/** The local time on `day`, `minutes` after midnight (24:00 is the next midnight). */
export function atMinutes(day: Date, minutes: number): Date {
  const w = wall(day);
  if (minutes >= MINUTES_PER_DAY) return fromWall(w.year, w.month, w.day + 1);
  return fromWall(w.year, w.month, w.day, Math.floor(minutes / 60), minutes % 60);
}

/** The local day of the month. */
export function dayOfMonth(date: Date): number {
  return wall(date).day;
}

export function formatTime(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone: zone });
}

/** The local date for people; by default `16 June 2026`, an accessible name for a day. */
export function formatDate(
  date: Date,
  options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long", year: "numeric" },
): string {
  return date.toLocaleDateString(undefined, { ...options, timeZone: zone });
}

/** The local day of the month in the browser's locale's digits, for a day's heading or cell. */
export function formatDay(date: Date): string {
  return formatDate(date, { day: "numeric" });
}

/** The local year in the browser's locale's digits. */
export function formatYear(date: Date): string {
  return formatDate(date, { year: "numeric" });
}

/** A `YYYY-MM-DD` date for people, like "Thu, Dec 24". */
export function formatIsoDate(value: string, options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }): string {
  return new Date(`${value}T12:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

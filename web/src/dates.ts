/**
 * Date helpers for the views. For now everything is shown in the browser's
 * own time zone (local `Date` methods); a per-User zone setting replaces
 * this later. Days of the week count as `Date#getDay` does: 0 is Sunday.
 */

export const MINUTES_PER_DAY = 24 * 60;

export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, date.getHours(), date.getMinutes());
}

/** 00:00 on the first day of the week holding `date`; weeks start on `weekStart` (0 is Sunday, 1 Monday). */
export function startOfWeek(date: Date, weekStart = 1): Date {
  const day = startOfDay(date);
  return addDays(day, -((day.getDay() - weekStart + 7) % 7));
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

/** The same day `months` later, clamped to the month's last day (31 January + 1 → 28 February). */
export function addMonths(date: Date, months: number): Date {
  const first = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(date.getDate(), last));
}

/** Saturday or Sunday. */
export function isWeekend(date: Date): boolean {
  return date.getDay() === 0 || date.getDay() === 6;
}

/** The name of a day of the week (0 is Sunday), in the browser's language. */
export function weekdayName(day: number, style: "long" | "short" | "narrow" = "long"): string {
  // 4 January 2026 is a Sunday.
  return new Date(2026, 0, 4 + day).toLocaleDateString(undefined, { weekday: style });
}

/** `16 June 2026`, an accessible name for a day. */
export function formatDate(date: Date): string {
  return date.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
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

/** `YYYY-MM-DD` of a local date. */
export function isoDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A local date from `YYYY-MM-DD`, or null. */
export function parseIsoDate(value: string | null): Date | null {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The value of an `<input type="datetime-local">` for a local time. */
export function toLocalInput(date: Date): string {
  return `${isoDate(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A local time from an `<input type="datetime-local">` value, or null. */
export function fromLocalInput(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Minutes since local midnight of `day`, clamped to the day. */
export function minutesInto(day: Date, time: Date): number {
  const start = startOfDay(day);
  if (time <= start) return 0;
  if (time >= addDays(start, 1)) return MINUTES_PER_DAY;
  return time.getHours() * 60 + time.getMinutes();
}

/** A local time on `day`, `minutes` after midnight (24:00 is the next midnight). */
export function atMinutes(day: Date, minutes: number): Date {
  const start = startOfDay(day);
  if (minutes >= MINUTES_PER_DAY) return addDays(start, 1);
  return new Date(start.getFullYear(), start.getMonth(), start.getDate(), Math.floor(minutes / 60), minutes % 60);
}

export function formatTime(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * What each view shows for a date and the User's settings, and how next
 * and previous move it. Pure functions over local dates (in the User's zone, see dates.ts).
 */
import type { ViewSettings } from "./api.ts";
import { addDays, addMonths, currentTimeZone, dateOn, formatDate, formatYear, isWeekend, startOfDay, startOfMonth, startOfWeek, yearOf } from "./dates.ts";
import { t } from "./i18n.ts";

export const VIEWS = ["day", "week", "month", "year", "agenda", "custom"] as const;
export type ViewKind = (typeof VIEWS)[number];

/** How far ahead the agenda looks. */
export const AGENDA_DAYS = 30;

export function parseView(value: string | null, fallback: ViewKind = "week"): ViewKind {
  return VIEWS.includes(value as ViewKind) ? (value as ViewKind) : fallback;
}

export interface ViewRange {
  /** Occurrences are fetched for [start, end). */
  start: Date;
  end: Date;
  /** The day columns (day, week, custom) or cells (month) shown, in order; empty for year and agenda. */
  days: Date[];
}

export function viewRange(view: ViewKind, date: Date, settings: ViewSettings): ViewRange {
  const day = startOfDay(date);
  const shown = (d: Date) => settings.showWeekends || !isWeekend(d);
  switch (view) {
    case "day":
      return { start: day, end: addDays(day, 1), days: [day] };
    case "week": {
      const start = startOfWeek(day, settings.weekStart);
      return { start, end: addDays(start, 7), days: daysBetween(start, addDays(start, 7)).filter(shown) };
    }
    case "custom": {
      const days = collect(day, 1, settings.customDays, shown);
      return { start: days[0]!, end: addDays(days.at(-1)!, 1), days };
    }
    case "month": {
      const first = startOfMonth(day);
      const start = startOfWeek(first, settings.weekStart);
      const end = addDays(startOfWeek(addDays(addMonths(first, 1), -1), settings.weekStart), 7);
      return { start, end, days: daysBetween(start, end).filter(shown) };
    }
    case "year": {
      const start = dateOn(yearOf(day), 0, 1);
      return { start, end: dateOn(yearOf(day) + 1, 0, 1), days: [] };
    }
    case "agenda":
      return { start: day, end: addDays(day, AGENDA_DAYS), days: [] };
  }
}

/** The date one period (`by` = 1) after or before (`by` = -1) the view at `date`. */
export function step(view: ViewKind, date: Date, by: 1 | -1, settings: ViewSettings): Date {
  switch (view) {
    case "day":
      return addDays(date, by);
    case "week":
      return addDays(date, 7 * by);
    case "month":
      return addMonths(date, by);
    case "year":
      return addMonths(date, 12 * by);
    case "agenda":
      return addDays(date, AGENDA_DAYS * by);
    case "custom": {
      // The days just after the last shown, or the same number just before the first.
      const shown = (d: Date) => settings.showWeekends || !isWeekend(d);
      const { days } = viewRange("custom", date, settings);
      if (by === 1) return addDays(days.at(-1)!, 1);
      return collect(addDays(days[0]!, -1), -1, settings.customDays, shown).at(-1)!;
    }
  }
}

/** What next and previous move by: "week", "4 days". */
export function periodName(view: ViewKind, settings: ViewSettings): string {
  if (view === "custom") return t("period.days", { count: settings.customDays });
  if (view === "agenda") return t("period.days", { count: AGENDA_DAYS });
  return t(`period.${view}`);
}

/** The view switcher's name for a view. */
export function viewName(view: ViewKind, settings: ViewSettings): string {
  if (view === "custom") return t("view.days", { count: settings.customDays });
  return t(`view.${view}`);
}

/** The heading over the view: "June 2026", "Tuesday 16 June 2026", "2026". */
export function viewTitle(view: ViewKind, date: Date, range: ViewRange): string {
  switch (view) {
    case "day":
      return formatDate(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    case "month":
      return formatDate(date, { month: "long", year: "numeric" });
    case "year":
      return formatYear(date);
    case "agenda":
      return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: currentTimeZone() }).formatRange(
        range.start,
        addDays(range.end, -1),
      );
    case "week":
    case "custom": {
      const middle = range.days[Math.floor(range.days.length / 2)] ?? range.start;
      return formatDate(middle, { month: "long", year: "numeric" });
    }
  }
}

function daysBetween(start: Date, end: Date): Date[] {
  const out: Date[] = [];
  for (let d = start; d < end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** `count` days that pass `keep`, walking from `from` (inclusive) in direction `by`. */
function collect(from: Date, by: 1 | -1, count: number, keep: (d: Date) => boolean): Date[] {
  const out: Date[] = [];
  for (let d = from; out.length < count; d = addDays(d, by)) if (keep(d)) out.push(d);
  return out;
}

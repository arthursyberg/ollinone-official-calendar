import { DAY_MS, instantAt, wallTime } from "./time.ts";

/**
 * Recurrence rules: iCalendar RRULEs (RFC 5545), parsed, written back and
 * turned into the starts of a series. Pure; `src/occurrences.ts` uses it.
 *
 * Supported: FREQ DAILY, WEEKLY, MONTHLY or YEARLY, INTERVAL, COUNT or
 * UNTIL, BYDAY (with ordinals like `2TU` or `-1FR` in monthly and yearly
 * rules), BYMONTHDAY (negative counts from the month's end), BYMONTH,
 * BYSETPOS and WKST. Sub-daily frequencies, BYYEARDAY, BYWEEKNO and
 * BYHOUR/BYMINUTE/BYSECOND are refused: a calendar event's time of day is
 * its start's.
 *
 * Starts are worked out on the wall clock of the event's zone, then turned
 * into instants, so a 09:00 meeting stays at 09:00 across daylight-saving
 * changes. A wall time the clocks skip moves forward by the gap, and one
 * that happens twice is the first (RFC 5545).
 */

export type Frequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const FREQUENCIES: readonly Frequency[] = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];

export interface Rule {
  freq: Frequency;
  interval: number;
  /** How many occurrences in all, the start included. */
  count?: number;
  /**
   * The last moment an occurrence may start: an instant, or a date (the
   * event's local date of the start, inclusive) as `YYYY-MM-DD`.
   */
  until?: { instant: Date } | { date: string };
  /** Weekdays (0 is Sunday); `n` is the ordinal within the month or year (0: every one). */
  byDay?: { n: number; day: number }[];
  byMonthDay?: number[];
  /** 1 is January. */
  byMonth?: number[];
  bySetPos?: number[];
  /** The day weeks start on (0 is Sunday); Monday unless given. */
  wkst: number;
}

/** The longest RRULE text accepted. */
const MAX_LENGTH = 500;

function intList(value: string, min: number, max: number, zero = false): number[] | null {
  const out: number[] = [];
  for (const part of value.split(",")) {
    if (!/^[+-]?\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (Math.abs(n) < min || Math.abs(n) > max || (!zero && n === 0)) return null;
    out.push(n);
  }
  return out;
}

/** Parses an RRULE (with or without `RRULE:`); null if invalid or unsupported. */
export function parseRule(text: unknown): Rule | null {
  if (typeof text !== "string" || text.length === 0 || text.length > MAX_LENGTH) return null;
  const body = text.replace(/^RRULE:/i, "").toUpperCase();
  const parts = new Map<string, string>();
  for (const part of body.split(";")) {
    const match = /^([A-Z]+)=([A-Z0-9,+\-]+)$/.exec(part);
    if (!match || parts.has(match[1]!)) return null;
    parts.set(match[1]!, match[2]!);
  }
  const freq = parts.get("FREQ") as Frequency | undefined;
  if (!freq || !FREQUENCIES.includes(freq)) return null;
  const rule: Rule = { freq, interval: 1, wkst: 1 };
  for (const [key, value] of parts) {
    switch (key) {
      case "FREQ":
        break;
      case "INTERVAL":
      case "COUNT": {
        if (!/^\d{1,4}$/.test(value) || Number(value) < 1) return null;
        if (key === "INTERVAL") rule.interval = Number(value);
        else rule.count = Number(value);
        break;
      }
      case "UNTIL": {
        const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/.exec(value);
        if (!m) return null;
        const [, y, mo, d, h, mi, s] = m;
        const date = `${y}-${mo}-${d}`;
        const instant = new Date(`${date}T${h ?? "00"}:${mi ?? "00"}:${s ?? "00"}Z`);
        if (Number.isNaN(instant.getTime()) || instant.toISOString().slice(0, 10) !== date) return null;
        rule.until = h === undefined ? { date } : { instant };
        break;
      }
      case "BYDAY": {
        const days: { n: number; day: number }[] = [];
        for (const part of value.split(",")) {
          const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(part);
          if (!m) return null;
          const n = m[1] === undefined ? 0 : Number(m[1]);
          if (m[1] !== undefined && (n === 0 || Math.abs(n) > 53)) return null;
          days.push({ n, day: DAYS.indexOf(m[2] as (typeof DAYS)[number]) });
        }
        rule.byDay = days;
        break;
      }
      case "BYMONTHDAY": {
        const list = intList(value, 1, 31);
        if (!list) return null;
        rule.byMonthDay = list;
        break;
      }
      case "BYMONTH": {
        const list = intList(value, 1, 12);
        if (!list || list.some((n) => n < 0)) return null;
        rule.byMonth = list;
        break;
      }
      case "BYSETPOS": {
        const list = intList(value, 1, 366);
        if (!list) return null;
        rule.bySetPos = list;
        break;
      }
      case "WKST": {
        const day = DAYS.indexOf(value as (typeof DAYS)[number]);
        if (day < 0) return null;
        rule.wkst = day;
        break;
      }
      default:
        return null;
    }
  }
  if (rule.count !== undefined && rule.until !== undefined) return null;
  // Ordinal weekdays only make sense within a month or a year, and a
  // month day never in a weekly rule (RFC 5545 3.3.10).
  if (rule.byDay?.some((d) => d.n !== 0) && (freq === "DAILY" || freq === "WEEKLY")) return null;
  if (rule.byMonthDay && freq === "WEEKLY") return null;
  if (rule.bySetPos && !rule.byDay && !rule.byMonthDay && !rule.byMonth) return null;
  return rule;
}

/** The rule as RRULE text (without `RRULE:`), in a fixed order. */
export function formatRule(rule: Rule): string {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.byMonth) parts.push(`BYMONTH=${rule.byMonth.join(",")}`);
  if (rule.byMonthDay) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(",")}`);
  if (rule.byDay) parts.push(`BYDAY=${rule.byDay.map((d) => `${d.n || ""}${DAYS[d.day]}`).join(",")}`);
  if (rule.bySetPos) parts.push(`BYSETPOS=${rule.bySetPos.join(",")}`);
  if (rule.wkst !== 1) parts.push(`WKST=${DAYS[rule.wkst]}`);
  if (rule.count !== undefined) parts.push(`COUNT=${rule.count}`);
  if (rule.until) {
    parts.push(
      "instant" in rule.until
        ? `UNTIL=${rule.until.instant.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`
        : `UNTIL=${rule.until.date.replace(/-/g, "")}`,
    );
  }
  return parts.join(";");
}

/** What a series needs to generate its starts. */
export interface Series {
  /** The first occurrence's start; for an all-day event 00:00 UTC of its date. */
  start: Date;
  allDay: boolean;
  timeZone: string;
  rule: Rule;
}

/** Day numbers count days since 1970-01-01. */
const dayOf = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / DAY_MS;
const weekdayOf = (day: number) => (((day + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
function ymd(day: number): [number, number, number] {
  const date = new Date(day * DAY_MS);
  return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
}

/** The days of `days` (sorted) whose weekday matches `byDay`, ordinals counted within `days`. */
function matchWeekdays(days: number[], byDay: { n: number; day: number }[]): number[] {
  const out = new Set<number>();
  for (const { n, day } of byDay) {
    const matching = days.filter((d) => weekdayOf(d) === day);
    if (n === 0) matching.forEach((d) => out.add(d));
    else {
      const pick = n > 0 ? matching[n - 1] : matching[matching.length + n];
      if (pick !== undefined) out.add(pick);
    }
  }
  return [...out];
}

function range(first: number, length: number): number[] {
  return Array.from({ length }, (_, i) => first + i);
}

/** The candidate days of one month in a monthly or yearly rule. */
function monthDays(y: number, m: number, rule: Rule, startDayOfMonth: number): number[] {
  const dim = daysInMonth(y, m);
  const first = dayOf(y, m, 1);
  let days: number[] | null = null;
  if (rule.byMonthDay) {
    days = rule.byMonthDay.map((n) => (n > 0 ? n : dim + 1 + n)).filter((n) => n >= 1 && n <= dim).map((n) => first + n - 1);
  }
  if (rule.byDay) {
    const matched = matchWeekdays(range(first, dim), rule.byDay);
    days = days ? days.filter((d) => matched.includes(d)) : matched;
  }
  if (!days) days = startDayOfMonth <= dim ? [first + startDayOfMonth - 1] : [];
  return days;
}

/** The candidate days of the `p`-th period from the start, and the first day of that period. */
function period(rule: Rule, startDay: number, p: number): { first: number; days: number[] } {
  const [y0, m0, d0] = ymd(startDay);
  switch (rule.freq) {
    case "DAILY": {
      const day = startDay + p * rule.interval;
      const [y, m, d] = ymd(day);
      const dim = daysInMonth(y, m);
      const keep =
        (!rule.byMonth || rule.byMonth.includes(m)) &&
        (!rule.byMonthDay || rule.byMonthDay.some((n) => (n > 0 ? n : dim + 1 + n) === d)) &&
        (!rule.byDay || rule.byDay.some((b) => b.day === weekdayOf(day)));
      return { first: day, days: keep ? [day] : [] };
    }
    case "WEEKLY": {
      const weekStart = startDay - ((weekdayOf(startDay) - rule.wkst + 7) % 7) + 7 * p * rule.interval;
      const weekdays = rule.byDay ? rule.byDay.map((b) => b.day) : [weekdayOf(startDay)];
      const days = [...new Set(weekdays.map((wd) => weekStart + ((wd - rule.wkst + 7) % 7)))];
      return { first: weekStart, days: days.filter((d) => !rule.byMonth || rule.byMonth.includes(ymd(d)[1])) };
    }
    case "MONTHLY": {
      const index = m0 - 1 + p * rule.interval;
      const y = y0 + Math.floor(index / 12);
      const m = (index % 12) + 1;
      const days = !rule.byMonth || rule.byMonth.includes(m) ? monthDays(y, m, rule, d0) : [];
      return { first: dayOf(y, m, 1), days };
    }
    case "YEARLY": {
      const y = y0 + p * rule.interval;
      let days: number[];
      if (rule.byMonth) days = rule.byMonth.flatMap((m) => monthDays(y, m, rule, d0));
      else if (rule.byMonthDay) days = range(1, 12).flatMap((m) => monthDays(y, m, rule, d0));
      else if (rule.byDay) days = matchWeekdays(range(dayOf(y, 1, 1), dayOf(y + 1, 1, 1) - dayOf(y, 1, 1)), rule.byDay);
      else days = d0 <= daysInMonth(y, m0) ? [dayOf(y, m0, d0)] : [];
      return { first: dayOf(y, 1, 1), days };
    }
  }
}

/** The last day number this module works with (9999-12-31). */
const LAST_DAY = dayOf(9999, 12, 31);

/**
 * The starts of a series in order, the event's own start first (it always
 * counts as an occurrence, as in RFC 5545), until the rule ends or a start
 * would come after `limit`.
 */
export function* seriesStarts(series: Series, limit: Date): Generator<Date> {
  const { rule, allDay, timeZone } = series;
  const startWall = allDay ? series.start.getTime() : wallTime(series.start, timeZone);
  const startDay = Math.floor(startWall / DAY_MS);
  const timeOfDay = startWall - startDay * DAY_MS;
  const toInstant = (day: number) => (allDay ? new Date(day * DAY_MS) : instantAt(day * DAY_MS + timeOfDay, timeZone));
  const untilDay = rule.until && "date" in rule.until ? Date.parse(`${rule.until.date}T00:00:00Z`) / DAY_MS : null;
  const untilInstant = rule.until && "instant" in rule.until ? rule.until.instant.getTime() : null;
  // Two days' margin covers any zone's offset from the day numbers.
  const lastDay = Math.min(LAST_DAY, Math.floor(limit.getTime() / DAY_MS) + 2);
  let count = 0;

  function* emit(day: number): Generator<Date, boolean> {
    const instant = toInstant(day);
    if (untilDay !== null && day > untilDay) return false;
    if (untilInstant !== null && instant.getTime() > untilInstant) return false;
    if (instant > limit) return false;
    yield instant;
    count++;
    return rule.count === undefined || count < rule.count;
  }

  if (!(yield* emit(startDay))) return;
  for (let p = 0; ; p++) {
    const { first, days } = period(rule, startDay, p);
    if (first > lastDay) return;
    let set = [...new Set(days)].sort((a, b) => a - b);
    if (rule.bySetPos) {
      const picked = rule.bySetPos.map((n) => (n > 0 ? set[n - 1] : set[set.length + n])).filter((d) => d !== undefined);
      set = [...new Set(picked)].sort((a, b) => a - b);
    }
    for (const day of set) {
      if (day <= startDay) continue;
      if (!(yield* emit(day))) return;
    }
  }
}

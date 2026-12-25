import { formatRule, type Rule } from "./recurrence.ts";
import { DAY_MS, formatDate, instantAt, wallTime } from "./time.ts";

/**
 * Quick add: reads one line of plain English ("Lunch with Ana Fri 1pm at
 * Luigi's") into a draft event, locally, with no outside service. Pure:
 * the caller gives the time now and the User's zone.
 *
 * What it understands (any order, any case):
 * - Dates: `today`, `tonight`, `tomorrow` (`tmrw`), weekdays (`fri`,
 *   `friday`, `this fri`: the next one, today included; `next fri`: the
 *   next one after today), `Dec 24`, `24 Dec`, `December 24th`,
 *   `24th of December`, with an optional year, `12/24` (month first),
 *   `12/24/2027`, `2026-12-24`, `the 24th` (the next 24th), `in 3 days`,
 *   `in 2 weeks`, `in 1 month`. A date without a year that has passed is
 *   next year's. `on` before any of them is fine.
 * - Times: `1pm`, `1:30 pm`, `13:00`, `noon`, `midnight`, `at 3` (a bare
 *   hour 1-7 is afternoon, 8-11 morning), ranges `1-2pm`, `11-1pm`,
 *   `10am to 11:30am`, `from 1 to 3pm`, `until 3pm`, and `morning` (9:00),
 *   `afternoon` (14:00), `evening` and `tonight` (19:00, and their bare
 *   hours are afternoon); `night` too, but only after a date or `at`
 *   ("Movie night Fri" keeps it in the title). `in 2 hours` is that long from now.
 * - Durations: `for 2 hours`, `for 30 min`, `for 1h30`, `for 1.5 hours`,
 *   `for an hour`, `for half an hour`, `for 3 days`. Without an end or a
 *   duration a timed event lasts an hour.
 * - All day: a date without a time, or `all day`. `Dec 24-26`, `Dec 24 to
 *   Dec 26` and `for 3 days` span days.
 * - Locations: `at Luigi's`, `@ Luigi's`, and `in Berlin` (a capitalized
 *   word): up to the next thing it recognizes.
 * - Guests: `with Ana`, `with Ana and Ben`, `with Ana, Ben & Cy`, and
 *   `@ana` handles. "with …" stays in the title; handles don't.
 * - Repeats: `daily`, `weekly`, `monthly`, `yearly` (`annually`),
 *   `every day|week|month|year`, `every 2 weeks`, `every other week`,
 *   `biweekly`, `every weekday`, `every weekend`, `every Monday`,
 *   `every Mon and Wed`, `every other Friday`, `on Mondays`, ended by
 *   `until Dec 31` or `10 times`. A weekday rule starts on its first day.
 *
 * Words it doesn't recognize make the title. With no date and no time, the
 * event starts at the next full hour; a time with no date is today's if it
 * is still ahead, else tomorrow's.
 */
export interface QuickAddDraft {
  title: string;
  allDay: boolean;
  /** Timed: instants. All day: 00:00 UTC of the first date and of the day after the last. */
  start: Date;
  end: Date;
  timeZone: string;
  location: string;
  /** Canonical RRULE text, or null. */
  rrule: string | null;
  /** Guests as typed (`Ana`, `ana` from `@ana`), in order, without repeats. */
  guests: string[];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0, sundays: 0, suns: 0,
  mon: 1, monday: 1, mondays: 1, mons: 1,
  tue: 2, tues: 2, tuesday: 2, tuesdays: 2,
  wed: 3, weds: 3, wednesday: 3, wednesdays: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, thursdays: 4,
  fri: 5, friday: 5, fridays: 5, fris: 5,
  sat: 6, saturday: 6, saturdays: 6, sats: 6,
};
const PLURAL_WEEKDAYS = new Set(["sundays", "mondays", "tuesdays", "wednesdays", "thursdays", "fridays", "saturdays", "suns", "mons", "weds", "fris", "sats"]);

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5,
  jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const PARTS_OF_DAY: Record<string, number> = { morning: 9 * 60, afternoon: 14 * 60, evening: 19 * 60, night: 19 * 60, tonight: 19 * 60 };

const TIME = /^(\d{1,2})(?::(\d{2}))?(am|pm|a|p|a\.m\.|p\.m\.)?$/;
const ORDINAL = /^(\d{1,2})(st|nd|rd|th)?$/;

/** A time of day as read, before am/pm is settled. */
interface ClockTime {
  minutes: number;
  /** Whether it says am/pm or is plainly a 24-hour time (13:00, 0:30, noon). */
  fixed: boolean;
}

interface Found {
  /** Wall-clock date as days since the epoch. */
  date?: number;
  endDate?: number;
  start?: ClockTime;
  end?: ClockTime;
  /** Minutes (timed) or days (all day) the event lasts. */
  durationMinutes?: number;
  durationDays?: number;
  allDay?: boolean;
  partOfDay?: number;
  /** An instant (from `in 2 hours`). */
  at?: number;
  location?: string;
  guests: string[];
  rule?: { freq: Rule["freq"]; interval: number; byDay?: number[] };
  until?: number;
  count?: number;
}

interface Token {
  /** As typed. */
  text: string;
  /** Lowercase, without trailing punctuation. */
  word: string;
}

interface Context {
  tokens: Token[];
  today: number;
  found: Found;
}

/** Tries to read something at `i`; answers how many tokens it took (0: nothing). */
type Matcher = (ctx: Context, i: number) => number;

export function parseQuickAdd(text: string, options: { now: Date; timeZone: string }): QuickAddDraft {
  const { now, timeZone } = options;
  const nowWall = wallTime(now, timeZone);
  const today = Math.floor(nowWall / DAY_MS);
  const tokens = text
    .split(/\s+/)
    .filter((t) => t !== "")
    .map((t) => ({ text: t, word: t.toLowerCase().replace(/[,;!?]+$/, "").replace(/\.$/, "") }));
  const found: Found = { guests: [] };
  const ctx: Context = { tokens, today, found };

  // Each token is either taken by a matcher, kept in the title (guests
  // "with Ana" read naturally there), or left for the title.
  const title: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    const guests = matchWith(ctx, i);
    if (guests > 0) {
      for (let k = i; k < i + guests; k++) title.push(tokens[k]!.text);
      i += guests;
      continue;
    }
    const n = matchAny(ctx, i, true);
    if (n > 0) {
      // Punctuation after what was taken still separates the title.
      const last = tokens[i + n - 1]!.text;
      if (/[,;]$/.test(last) && title.length > 0) title[title.length - 1] = title[title.length - 1]!.replace(/[,;]*$/, ",");
      i += n;
    } else {
      title.push(tokens[i]!.text);
      i++;
    }
  }

  const draft = assemble(found, { today, nowWall, now, timeZone });
  return { ...draft, title: cleanTitle(title), location: found.location ?? "", guests: [...new Set(found.guests)], timeZone };
}

/** Matchers in the order they are tried. Locations come last: they run to the next thing recognized. */
const MATCHERS: Matcher[] = [matchRepeat, matchCount, matchUntil, matchDuration, matchAllDay, matchRelative, matchTimeRange, matchDate, matchTime, matchPartOfDay, matchHandle];

function matchAny(ctx: Context, i: number, withLocation: boolean): number {
  for (const m of MATCHERS) {
    const n = m(ctx, i);
    if (n > 0) return n;
  }
  return withLocation ? matchLocation(ctx, i) : 0;
}

/** Whether something other than a location or guests starts at `i` (without recording it). */
function boundary(ctx: Context, i: number): boolean {
  const word = ctx.tokens[i]?.word;
  if (word === undefined) return true;
  if (word === "with" || word === "at" || word === "@") return true;
  const scratch: Context = { ...ctx, found: { guests: [] } };
  return MATCHERS.some((m) => m(scratch, i) > 0);
}

function word(ctx: Context, i: number): string | undefined {
  return ctx.tokens[i]?.word;
}

// Repeats ------------------------------------------------------------------

function matchRepeat(ctx: Context, i: number): number {
  const w = word(ctx, i);
  if (w === undefined || ctx.found.rule) return 0;
  const simple: Record<string, Rule["freq"]> = { daily: "DAILY", weekly: "WEEKLY", monthly: "MONTHLY", yearly: "YEARLY", annually: "YEARLY" };
  if (simple[w]) {
    ctx.found.rule = { freq: simple[w], interval: 1 };
    return 1;
  }
  if (w === "biweekly" || w === "fortnightly") {
    ctx.found.rule = { freq: "WEEKLY", interval: 2 };
    return 1;
  }
  if (w === "weekdays") {
    ctx.found.rule = { freq: "WEEKLY", interval: 1, byDay: [1, 2, 3, 4, 5] };
    return 1;
  }
  // "on Mondays", "Mondays and Wednesdays"
  const plural = (j: number) => PLURAL_WEEKDAYS.has(word(ctx, j) ?? "");
  const lead = w === "on" && plural(i + 1) ? 1 : 0;
  if (plural(i + lead)) {
    const [days, n] = weekdayList(ctx, i + lead);
    ctx.found.rule = { freq: "WEEKLY", interval: 1, byDay: days };
    return lead + n;
  }
  if (w !== "every") return 0;
  let j = i + 1;
  let interval = 1;
  if (word(ctx, j) === "other") {
    interval = 2;
    j++;
  } else if (/^\d{1,3}$/.test(word(ctx, j) ?? "") && Number(word(ctx, j)) > 0) {
    interval = Number(word(ctx, j));
    j++;
  }
  const unit = word(ctx, j);
  if (unit === undefined) return 0;
  const units: Record<string, Rule["freq"]> = { day: "DAILY", days: "DAILY", week: "WEEKLY", weeks: "WEEKLY", month: "MONTHLY", months: "MONTHLY", year: "YEARLY", years: "YEARLY" };
  if (units[unit]) {
    ctx.found.rule = { freq: units[unit], interval };
    return j + 1 - i;
  }
  if (unit === "weekday" || unit === "weekdays") {
    ctx.found.rule = { freq: "WEEKLY", interval, byDay: [1, 2, 3, 4, 5] };
    return j + 1 - i;
  }
  if (unit === "weekend" || unit === "weekends") {
    ctx.found.rule = { freq: "WEEKLY", interval, byDay: [6, 0] };
    return j + 1 - i;
  }
  if (WEEKDAYS[unit] !== undefined) {
    const [days, n] = weekdayList(ctx, j);
    ctx.found.rule = { freq: "WEEKLY", interval, byDay: days };
    return j + n - i;
  }
  return 0;
}

/** Weekdays joined by `and`, `&` or commas, starting at `i`. */
function weekdayList(ctx: Context, i: number): [number[], number] {
  const days: number[] = [];
  let j = i;
  while (WEEKDAYS[word(ctx, j) ?? ""] !== undefined) {
    days.push(WEEKDAYS[word(ctx, j)!]!);
    const next = word(ctx, j + 1);
    if ((next === "and" || next === "&") && WEEKDAYS[word(ctx, j + 2) ?? ""] !== undefined) j += 2;
    else j++;
  }
  return [[...new Set(days)], j - i];
}

function matchCount(ctx: Context, i: number): number {
  const lead = word(ctx, i) === "for" ? 1 : 0;
  const n = word(ctx, i + lead);
  if (!n || !/^\d{1,3}$/.test(n) || Number(n) < 1 || word(ctx, i + lead + 1) !== "times") return 0;
  ctx.found.count = Number(n);
  return lead + 2;
}

// Dates ----------------------------------------------------------------------

/** Reads a date at `i` without recording it: [days since the epoch, tokens taken], or null. */
function readDate(ctx: Context, i: number): [number, number] | null {
  const w = word(ctx, i);
  if (w === undefined) return null;
  const { today } = ctx;
  if (w === "today" || w === "tonight") return [today, 1];
  if (w === "tomorrow" || w === "tmrw" || w === "tmr" || w === "tomorrow's") return [today + 1, 1];
  if (w === "this" || w === "next") {
    const day = WEEKDAYS[word(ctx, i + 1) ?? ""];
    if (day === undefined || PLURAL_WEEKDAYS.has(word(ctx, i + 1)!)) return null;
    const ahead = (day - weekday(today) + 7) % 7;
    return [today + (w === "next" && ahead === 0 ? 7 : ahead), 2];
  }
  if (WEEKDAYS[w] !== undefined && !PLURAL_WEEKDAYS.has(w)) {
    return [today + ((WEEKDAYS[w]! - weekday(today) + 7) % 7), 1];
  }
  // 2026-12-24
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(w);
  if (m) return validDate(Number(m[1]), Number(m[2]), Number(m[3]), 1);
  // 12/24, 12/24/2027, 12/24/27
  m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(w);
  if (m) {
    const year = m[3] === undefined ? undefined : Number(m[3].length === 2 ? `20${m[3]}` : m[3]);
    return dayOfYear(ctx, Number(m[1]), Number(m[2]), year, 1);
  }
  // Dec 24, Dec 24th, Dec 24 2027, December 24, 2027
  if (MONTHS[w] !== undefined) {
    const d = ORDINAL.exec(word(ctx, i + 1) ?? "");
    if (!d) return null;
    const year = readYear(ctx, i + 2);
    return dayOfYear(ctx, MONTHS[w]!, Number(d[1]), year, year === undefined ? 2 : 3);
  }
  // 24 Dec, 24th December, 24th of December
  const d = ORDINAL.exec(w);
  if (d) {
    const of = word(ctx, i + 1) === "of" ? 1 : 0;
    const month = MONTHS[word(ctx, i + 1 + of) ?? ""];
    if (month !== undefined && (d[2] !== undefined || of === 0)) {
      const year = readYear(ctx, i + 2 + of);
      return dayOfYear(ctx, month, Number(d[1]), year, (year === undefined ? 2 : 3) + of);
    }
  }
  // the 24th
  if (w === "the") {
    // the 3rd of July
    const dated = WEEKDAYS[word(ctx, i + 1) ?? ""] === undefined && word(ctx, i + 1) !== "the" ? readDate(ctx, i + 1) : null;
    if (dated) return [dated[0], dated[1] + 1];
    const n =/^(\d{1,2})(st|nd|rd|th)$/.exec(word(ctx, i + 1) ?? "");
    if (!n) return null;
    const day = Number(n[1]);
    const [y, mo, dd] = ymd(today);
    for (let k = 0; k < 13; k++) {
      const month = mo + k;
      const date = Date.UTC(y, month - 1, day) / DAY_MS;
      if (ymd(date)[2] === day && date >= today && (k > 0 || dd <= day)) return [date, 2];
    }
  }
  return null;
}

function readYear(ctx: Context, i: number): number | undefined {
  const w = word(ctx, i);
  return w !== undefined && /^\d{4}$/.test(w) ? Number(w) : undefined;
}

function validDate(y: number, mo: number, d: number, n: number): [number, number] | null {
  const date = Date.UTC(y, mo - 1, d) / DAY_MS;
  const [yy, mm, dd] = ymd(date);
  return yy === y && mm === mo && dd === d ? [date, n] : null;
}

/** That month and day in `year`, or (none given) the next one, today included. */
function dayOfYear(ctx: Context, month: number, day: number, year: number | undefined, n: number): [number, number] | null {
  if (month < 1 || month > 12) return null;
  if (year !== undefined) return validDate(year, month, day, n);
  const thisYear = ymd(ctx.today)[0];
  for (const y of [thisYear, thisYear + 1, thisYear + 2, thisYear + 3, thisYear + 4]) {
    const found = validDate(y, month, day, n);
    if (found && found[0] >= ctx.today) return found;
  }
  return null;
}

function matchDate(ctx: Context, i: number): number {
  if (ctx.found.date !== undefined) return 0;
  const lead = word(ctx, i) === "on" ? 1 : 0;
  // Dec 24-26
  const month = MONTHS[word(ctx, i + lead) ?? ""];
  const range = /^(\d{1,2})[-–](\d{1,2})$/.exec(word(ctx, i + lead + 1) ?? "");
  if (month !== undefined && range) {
    const first = dayOfYear(ctx, month, Number(range[1]), undefined, 2);
    const last = first && validDate(ymd(first[0])[0], month, Number(range[2]), 1);
    if (!first || !last || last[0] < first[0]) return 0;
    ctx.found.date = first[0];
    ctx.found.endDate = last[0];
    return lead + 2;
  }
  const read = readDate(ctx, i + lead);
  if (!read) return 0;
  ctx.found.date = read[0];
  if (word(ctx, i + lead) === "tonight") ctx.found.partOfDay ??= PARTS_OF_DAY.tonight;
  return lead + read[1];
}

function matchRelative(ctx: Context, i: number): number {
  if (word(ctx, i) !== "in") return 0;
  const amount = word(ctx, i + 1);
  const unit = word(ctx, i + 2);
  if (amount === undefined || unit === undefined) return 0;
  const n = amount === "a" || amount === "an" ? 1 : /^\d{1,3}$/.test(amount) ? Number(amount) : NaN;
  if (!Number.isFinite(n)) return 0;
  const found = ctx.found;
  if (/^(minutes?|mins?)$/.test(unit) || /^(hours?|hrs?)$/.test(unit)) {
    if (found.at !== undefined) return 0;
    found.at = n * (unit.startsWith("h") ? HOUR : MINUTE);
    return 3;
  }
  if (found.date !== undefined) return 0;
  const [y, mo, d] = ymd(ctx.today);
  if (/^days?$/.test(unit)) found.date = ctx.today + n;
  else if (/^weeks?$/.test(unit)) found.date = ctx.today + 7 * n;
  else if (/^months?$/.test(unit)) found.date = Math.min(Date.UTC(y, mo - 1 + n, d), Date.UTC(y, mo + n, 0)) / DAY_MS;
  else return 0;
  return 3;
}

function matchAllDay(ctx: Context, i: number): number {
  const w = word(ctx, i);
  if (w === "all-day" || (w === "all" && word(ctx, i + 1) === "day")) {
    ctx.found.allDay = true;
    return w === "all" ? 2 : 1;
  }
  return 0;
}

// Times ----------------------------------------------------------------------

/** Reads a time of day at `i`: [time, tokens taken], or null. `bare` accepts a lone number. */
function readTime(ctx: Context, i: number, bare: boolean): [ClockTime, number] | null {
  const w = word(ctx, i);
  if (w === undefined) return null;
  if (w === "noon" || w === "midday") return [{ minutes: 12 * 60, fixed: true }, 1];
  if (w === "midnight") return [{ minutes: 0, fixed: true }, 1];
  const m = TIME.exec(w);
  if (!m) return null;
  let meridiem = m[3]?.[0];
  let n = 1;
  const next = word(ctx, i + 1);
  if (!meridiem && next && /^(am|pm|a\.m\.|p\.m\.)$/.test(next)) {
    meridiem = next[0];
    n = 2;
  }
  const time = clock(Number(m[1]), m[2] === undefined ? 0 : Number(m[2]), meridiem, m[2] !== undefined || bare);
  return time ? [time, n] : null;
}

/** A time from hour, minute and am/pm (`a`/`p`); null if impossible or (without `ok`) a lone number. */
function clock(hour: number, minute: number, meridiem: string | undefined, ok: boolean): ClockTime | null {
  if (minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    return { minutes: ((hour % 12) + (meridiem === "p" ? 12 : 0)) * 60 + minute, fixed: true };
  }
  if (!ok || hour > 23) return null;
  return { minutes: hour * 60 + minute, fixed: hour === 0 || hour > 12 };
}

/** Settles a time without am/pm: 1-7 is afternoon (any hour is in the afternoon or evening), 8-11 morning. */
function settle(t: ClockTime, afternoon: boolean): number {
  if (t.fixed) return t.minutes;
  const hour = Math.floor(t.minutes / 60);
  if (hour === 12) return t.minutes;
  return hour < 8 || afternoon ? t.minutes + 12 * 60 : t.minutes;
}

/** A range's start without am/pm takes the end's half of the day if that keeps it first: "1-2pm", "11-1pm". */
function startMinutes(start: ClockTime, end: ClockTime | undefined, afternoon: boolean): number {
  if (!start.fixed && end?.fixed) {
    const s = start.minutes % (12 * 60);
    const before = [s, s + 12 * 60].filter((c) => c < end.minutes);
    if (before.length > 0) return Math.max(...before);
  }
  return settle(start, afternoon);
}

const TIME_LEADS = new Set(["at", "@", "from", "by", "starting"]);

function matchTime(ctx: Context, i: number): number {
  if (ctx.found.start) return 0;
  const lead = TIME_LEADS.has(word(ctx, i) ?? "") ? 1 : 0;
  const read = readTime(ctx, i + lead, lead === 1);
  if (!read) return 0;
  ctx.found.start = read[0];
  return lead + read[1];
}

const RANGE_WORDS = new Set(["-", "–", "to", "until", "till", "til", "through", "thru"]);

function matchTimeRange(ctx: Context, i: number): number {
  if (ctx.found.start) return 0;
  const w = word(ctx, i);
  if (w === undefined) return 0;
  // "1-2pm", "1pm-2:30pm" as one token
  const one = /^([^-–]+)[-–]([^-–]+)$/.exec(w);
  const lead = TIME_LEADS.has(w) ? 1 : 0;
  if (one && lead === 0) {
    const start = readTime({ ...ctx, tokens: [{ text: one[1]!, word: one[1]! }] }, 0, true);
    const end = readTime({ ...ctx, tokens: [{ text: one[2]!, word: one[2]! }, ...ctx.tokens.slice(i + 1, i + 2)] }, 0, true);
    if (start && end && (start[0].fixed || end[0].fixed || TIME.exec(one[2]!)?.[2] !== undefined || TIME.exec(one[1]!)?.[2] !== undefined)) {
      ctx.found.start = start[0];
      ctx.found.end = end[0];
      return end[1];
    }
    return 0;
  }
  // "from 1 to 3pm", "10am - 11am", "10am to 11:30am"
  const start = readTime(ctx, i + lead, true);
  if (!start) return 0;
  const sep = word(ctx, i + lead + start[1]);
  if (sep === undefined || !RANGE_WORDS.has(sep)) return 0;
  const end = readTime(ctx, i + lead + start[1] + 1, true);
  if (!end) return 0;
  // Bare numbers need a hint: "from", or an am/pm somewhere.
  if (lead === 0 && !start[0].fixed && !end[0].fixed) return 0;
  ctx.found.start = start[0];
  ctx.found.end = end[0];
  return lead + start[1] + 1 + end[1];
}

function matchUntil(ctx: Context, i: number): number {
  const w = word(ctx, i);
  if (w === undefined || !RANGE_WORDS.has(w) || w === "-") return 0;
  if (w !== "to" && w !== "-" && w !== "–") {
    const time = readTime(ctx, i + 1, true);
    if (time && !ctx.found.end && (time[0].fixed || ctx.found.start)) {
      ctx.found.end = time[0];
      return 1 + time[1];
    }
  }
  const lead = word(ctx, i + 1) === "the" && !/(st|nd|rd|th)$/.test(word(ctx, i + 2) ?? "") ? 1 : 0;
  const date = readDate(ctx, i + 1 + lead);
  if (date && ctx.found.until === undefined && (ctx.found.rule || ctx.found.date !== undefined)) {
    if (ctx.found.rule) ctx.found.until = date[0];
    else ctx.found.endDate = date[0];
    return 1 + lead + date[1];
  }
  // "to 26" after "Dec 24"
  if (w === "to" && ctx.found.date !== undefined && ctx.found.endDate === undefined) {
    const d = ORDINAL.exec(word(ctx, i + 1) ?? "");
    const [y, mo] = ymd(ctx.found.date);
    const end = d && validDate(y, mo, Number(d[1]), 1);
    if (end && end[0] > ctx.found.date && !TIME.exec(word(ctx, i + 1)!)?.[3]) {
      ctx.found.endDate = end[0];
      return 2;
    }
  }
  return 0;
}

function matchPartOfDay(ctx: Context, i: number): number {
  const w = word(ctx, i);
  const lead = w === "in" && word(ctx, i + 1) === "the" ? 2 : w === "this" || (w === "at" && word(ctx, i + 1) === "night") ? 1 : 0;
  const part = PARTS_OF_DAY[word(ctx, i + lead) ?? ""];
  // "night" before any date names the event ("Movie night Fri"); "Sat night" and "at night" are times.
  if (lead === 0 && w === "night" && ctx.found.date === undefined) return 0;
  if (part === undefined || word(ctx, i + lead) === "tonight" || ctx.found.partOfDay !== undefined) return 0;
  ctx.found.partOfDay = part;
  if (lead === 1 && w === "this") ctx.found.date ??= ctx.today;
  return lead + 1;
}

function matchDuration(ctx: Context, i: number): number {
  if (word(ctx, i) !== "for") return 0;
  let j = i + 1;
  let amount: number;
  const a = word(ctx, j);
  if (a === undefined) return 0;
  if (a === "half" && (word(ctx, j + 1) === "an" || word(ctx, j + 1) === "a") && /^(hour|hr)$/.test(word(ctx, j + 2) ?? "")) {
    ctx.found.durationMinutes = 30;
    return 4;
  }
  // 1h30, 90m, 2h
  const compact = /^(\d{1,3}(?:\.\d+)?)(h|hr|hrs|m|min|mins|d)(\d{1,2})?(m|min)?$/.exec(a);
  if (compact) {
    const n = Number(compact[1]);
    if (compact[2] === "d") ctx.found.durationDays = Math.max(1, Math.round(n));
    else ctx.found.durationMinutes = Math.round(compact[2]!.startsWith("h") ? n * 60 + Number(compact[3] ?? 0) : n);
    return 2;
  }
  if (a === "a" || a === "an" || a === "one") amount = 1;
  else if (/^\d{1,3}(\.\d+)?$/.test(a)) amount = Number(a);
  else return 0;
  j++;
  const unit = word(ctx, j);
  if (unit === undefined) return 0;
  if (/^(hours?|hrs?|h)$/.test(unit)) ctx.found.durationMinutes = Math.round(amount * 60);
  else if (/^(minutes?|mins?|m)$/.test(unit)) ctx.found.durationMinutes = Math.round(amount);
  else if (/^days?$/.test(unit)) ctx.found.durationDays = Math.max(1, Math.round(amount));
  else return 0;
  // "for 1 hour 30 minutes"
  if (/^\d{1,2}$/.test(word(ctx, j + 1) ?? "") && /^(minutes?|mins?|m)$/.test(word(ctx, j + 2) ?? "") && ctx.found.durationMinutes !== undefined) {
    ctx.found.durationMinutes += Number(word(ctx, j + 1));
    return j + 3 - i;
  }
  return j + 1 - i;
}

// Places and people --------------------------------------------------------

function matchLocation(ctx: Context, i: number): number {
  const w = word(ctx, i);
  const t = ctx.tokens[i]?.text;
  if (w === undefined || t === undefined || ctx.found.location !== undefined) return 0;
  let start: number;
  if (w === "at" || w === "@") start = i + 1;
  else if (w === "in" && /^[A-Z]/.test(ctx.tokens[i + 1]?.text ?? "") && MONTHS[word(ctx, i + 1)!] === undefined) start = i + 1;
  else return 0;
  let end = start;
  while (end < ctx.tokens.length && (end === start || !boundary(ctx, end))) end++;
  if (end === start) return 0;
  ctx.found.location = ctx.tokens
    .slice(start, end)
    .map((tok) => tok.text)
    .join(" ")
    .replace(/[,;]+$/, "");
  return end - i;
}

/** `with Ana`, `with Ana and Ben`, `with Ana, Ben & Cy`, `with @ana`: [tokens taken] (kept in the title). */
function matchWith(ctx: Context, i: number): number {
  if (word(ctx, i) !== "with") return 0;
  const names: string[] = [];
  let j = i + 1;
  let current: string[] = [];
  const flush = () => {
    if (current.length > 0) names.push(current.join(" "));
    current = [];
  };
  while (j < ctx.tokens.length) {
    const tok = ctx.tokens[j]!;
    const w = tok.word;
    if (current.length > 0 && (w === "and" || w === "&")) {
      flush();
      j++;
      continue;
    }
    if (boundary(ctx, j) && !tok.text.startsWith("@")) break;
    const name = tok.text.replace(/[,;.!?]+$/, "");
    if (/^@\w/.test(name)) {
      flush();
      names.push(name.slice(1));
    } else if (/^\p{Lu}/u.test(name)) current.push(name);
    else break;
    j++;
    if (/[,;]$/.test(tok.text)) flush();
  }
  flush();
  if (names.length === 0) return 0;
  ctx.found.guests.push(...names);
  // A trailing "and" belongs to the title ("with Ana and the team").
  while (j > i + 1 && /^(and|&)$/.test(word(ctx, j - 1)!)) j--;
  return j - i;
}

function matchHandle(ctx: Context, i: number): number {
  const t = ctx.tokens[i]?.text;
  const m = t === undefined ? null : /^@([\p{L}\p{N}_.\-]+?)[,;.!?]*$/u.exec(t);
  if (!m) return 0;
  ctx.found.guests.push(m[1]!);
  return 1;
}

// Putting it together --------------------------------------------------------

function assemble(found: Found, at: { today: number; nowWall: number; now: Date; timeZone: string }): Pick<QuickAddDraft, "allDay" | "start" | "end" | "rrule"> {
  const { today, nowWall, now, timeZone } = at;
  const afternoon = found.partOfDay !== undefined && found.partOfDay >= 12 * 60;
  let date = found.date;
  let rule = found.rule;

  // A weekday rule starts on its first day; one without days takes the given date's.
  const align = (d: number) => {
    if (!rule?.byDay) return d;
    for (let k = 0; k < 7; k++) if (rule.byDay.includes(weekday(d + k))) return d + k;
    return d;
  };

  const timed = found.start !== undefined || found.at !== undefined || (found.partOfDay !== undefined && !found.allDay);
  const allDay = !timed && (found.allDay || date !== undefined || found.durationDays !== undefined || found.endDate !== undefined);

  let rrule: string | null = null;
  const ruleText = (startDate: number) => {
    if (!rule) return null;
    const r: Rule = { freq: rule.freq, interval: rule.interval, wkst: 1 };
    if (rule.byDay) r.byDay = [...rule.byDay].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((day) => ({ n: 0, day }));
    if (found.count !== undefined) r.count = found.count;
    else if (found.until !== undefined && found.until >= startDate) r.until = { date: formatDate(new Date(found.until * DAY_MS)) };
    // A weekly rule on the start's own weekday alone says nothing more.
    if (r.byDay?.length === 1 && r.byDay[0]!.day === weekday(startDate) && rule.freq === "WEEKLY") delete r.byDay;
    return formatRule(r);
  };

  if (allDay) {
    const first = align(date ?? today);
    let last = found.endDate !== undefined && found.endDate >= first ? found.endDate : first;
    if (found.durationDays !== undefined) last = first + found.durationDays - 1;
    rrule = ruleText(first);
    return { allDay: true, start: new Date(first * DAY_MS), end: new Date((last + 1) * DAY_MS), rrule };
  }

  let startAt: Date;
  if (found.at !== undefined && found.start === undefined) {
    startAt = new Date(now.getTime() + found.at);
    date = Math.floor(wallTime(startAt, timeZone) / DAY_MS);
  } else if (found.start === undefined && found.partOfDay === undefined) {
    // Nothing said when: the next full hour (on the given or aligned date).
    if (date === undefined && !rule?.byDay) {
      startAt = instantAt(Math.ceil((nowWall + 1) / HOUR) * HOUR, timeZone);
      date = Math.floor(wallTime(startAt, timeZone) / DAY_MS);
    } else {
      const d = align(date ?? today);
      const minutes = d === today ? Math.ceil((nowWall + 1) / HOUR) * HOUR - today * DAY_MS : 9 * HOUR;
      startAt = instantAt(d * DAY_MS + minutes, timeZone);
      date = d;
    }
  } else {
    const minutes = found.start ? startMinutes(found.start, found.end, afternoon) : found.partOfDay!;
    if (date === undefined) {
      date = today;
      if (today * DAY_MS + minutes * MINUTE <= nowWall && !rule?.byDay) date = today + 1;
    }
    date = align(date);
    startAt = instantAt(date * DAY_MS + minutes * MINUTE, timeZone);
  }

  let endAt: Date;
  if (found.end) {
    const fromMidnight = Math.round((wallTime(startAt, timeZone) - date * DAY_MS) / MINUTE);
    let endMinutes = found.end.minutes;
    if (!found.end.fixed) {
      // The nearest reading after the start: "11-1" is 11 to 13.
      endMinutes = endMinutes + 12 * 60 > fromMidnight && endMinutes <= fromMidnight ? endMinutes + 12 * 60 : endMinutes;
    }
    const endDay = found.endDate !== undefined && found.endDate > date ? found.endDate : date;
    let endWall = endDay * DAY_MS + endMinutes * MINUTE;
    const startWall = wallTime(startAt, timeZone);
    if (endWall <= startWall) endWall += DAY_MS;
    endAt = instantAt(endWall, timeZone);
  } else if (found.durationMinutes !== undefined && found.durationMinutes > 0) {
    endAt = new Date(startAt.getTime() + found.durationMinutes * MINUTE);
  } else if (found.durationDays !== undefined) {
    endAt = instantAt(wallTime(startAt, timeZone) + found.durationDays * DAY_MS, timeZone);
  } else if (found.endDate !== undefined && found.endDate > date) {
    endAt = instantAt(wallTime(startAt, timeZone) + (found.endDate - date) * DAY_MS + HOUR, timeZone);
  } else {
    endAt = new Date(startAt.getTime() + HOUR);
  }
  rrule = ruleText(date);
  return { allDay: false, start: startAt, end: endAt, rrule };
}

/** The title from the words left over, without connecting words stranded at either end. */
function cleanTitle(words: string[]): string {
  const dangling = /^(on|at|from|for|in|by|-|–|,|starting|the|this|next|and|&)$/i;
  const out = [...words];
  while (out.length > 0 && dangling.test(out[out.length - 1]!.replace(/[,;]+$/, ""))) out.pop();
  while (out.length > 0 && /^(on|at|from|for|-|–|,)$/i.test(out[0]!)) out.shift();
  return out
    .join(" ")
    .replace(/[,;:\-–]+$/, "")
    .trim();
}

function weekday(day: number): number {
  return new Date(day * DAY_MS).getUTCDay();
}

function ymd(day: number): [number, number, number] {
  const d = new Date(day * DAY_MS);
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

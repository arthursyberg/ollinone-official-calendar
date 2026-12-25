/**
 * How an event repeats, as the event dialog edits it, and the iCalendar
 * RRULE it stands for (the server's `src/recurrence.ts` reads it). Rules
 * the simple form can't show are kept as a custom RRULE. Pure.
 */
import { weekdayName } from "./dates.ts";
import { t } from "./i18n.ts";

export type Frequency = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

export interface Repeat {
  kind: "none" | Frequency | "custom";
  interval: number;
  /** Weekly: the days (0 is Sunday). */
  weekdays: number[];
  /** Monthly: on the start's day of the month, or on its weekday ("the third Tuesday"). */
  monthly: "date" | "weekday";
  ends: "never" | "until" | "count";
  /** `YYYY-MM-DD`, the last date an occurrence may start on. */
  until: string;
  count: number;
  /** The RRULE of a custom rule. */
  custom: string;
}

const CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const FREQUENCIES: string[] = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"] satisfies Frequency[];

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Which of its weekday in the month a date is: 1 for the first, -1 for the last. */
function ordinalInMonth(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d + 7 > daysInMonth ? -1 : Math.ceil(d / 7);
}

function ordinalName(n: number): string {
  return n === -1 ? t("ordinal.last") : t(`ordinal.${n as 1 | 2 | 3 | 4 | 5}`);
}

/** The form's starting values for a rule, with `start` (`YYYY-MM-DD`) the series' first date. */
export function repeatFromRule(rrule: string | null, start: string): Repeat {
  const repeat: Repeat = {
    kind: "none",
    interval: 1,
    weekdays: [weekdayOf(start)],
    monthly: "date",
    ends: "never",
    until: "",
    count: 10,
    custom: rrule ?? "",
  };
  if (!rrule) return repeat;
  const parts = new Map(rrule.split(";").map((p) => p.split("=") as [string, string]));
  const freq = parts.get("FREQ") as Frequency;
  const known = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "BYMONTHDAY"]);
  const custom = { ...repeat, kind: "custom" as const };
  if (![...parts.keys()].every((k) => known.has(k)) || !FREQUENCIES.includes(freq)) return custom;
  repeat.kind = freq;
  repeat.interval = Number(parts.get("INTERVAL") ?? 1);
  if (parts.has("COUNT")) {
    repeat.ends = "count";
    repeat.count = Number(parts.get("COUNT"));
  }
  const until = parts.get("UNTIL");
  if (until) {
    repeat.ends = "until";
    repeat.until = `${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}`;
  }
  const byDay = parts.get("BYDAY");
  const byMonthDay = parts.get("BYMONTHDAY");
  if (freq === "WEEKLY" && byDay && !byMonthDay) {
    const days = byDay.split(",").map((d) => CODES.indexOf(d));
    if (days.some((d) => d < 0)) return custom;
    repeat.weekdays = days;
    return repeat;
  }
  if (freq === "MONTHLY" && byDay && !byMonthDay) {
    const weekday = `${ordinalInMonth(start)}${CODES[weekdayOf(start)]}`;
    if (byDay !== weekday) return custom;
    repeat.monthly = "weekday";
    return repeat;
  }
  if (freq === "MONTHLY" && byMonthDay && !byDay && Number(byMonthDay) === Number(start.slice(8))) return repeat;
  return byDay || byMonthDay ? custom : repeat;
}

/** The RRULE the form stands for (null: doesn't repeat), with `start` the first date. */
export function ruleFromRepeat(repeat: Repeat, start: string): string | null {
  if (repeat.kind === "none") return null;
  if (repeat.kind === "custom") return repeat.custom.trim().replace(/^RRULE:/i, "") || null;
  const parts = [`FREQ=${repeat.kind}`];
  if (repeat.interval > 1) parts.push(`INTERVAL=${repeat.interval}`);
  if (repeat.kind === "WEEKLY") {
    const days = [...new Set(repeat.weekdays.length > 0 ? repeat.weekdays : [weekdayOf(start)])];
    // Weeks start on Monday, as in RRULE.
    days.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    parts.push(`BYDAY=${days.map((d) => CODES[d]).join(",")}`);
  }
  if (repeat.kind === "MONTHLY" && repeat.monthly === "weekday") parts.push(`BYDAY=${ordinalInMonth(start)}${CODES[weekdayOf(start)]}`);
  if (repeat.ends === "count") parts.push(`COUNT=${Math.max(1, Math.floor(repeat.count) || 1)}`);
  if (repeat.ends === "until" && repeat.until) parts.push(`UNTIL=${repeat.until.replace(/-/g, "")}`);
  return parts.join(";");
}

/** The two ways a monthly rule can follow `start`: its day and its weekday. */
export function monthlyChoices(start: string): { date: string; weekday: string } {
  return {
    date: t("repeat.monthlyDate", { day: Number(start.slice(8)) }),
    weekday: t("repeat.monthlyWeekday", { ordinal: ordinalName(ordinalInMonth(start)), weekday: weekdayName(weekdayOf(start)) }),
  };
}

/** The unit after "Every N" for a frequency. */
export function unitName(kind: Frequency, interval: number): string {
  return t(`repeat.unit.${kind}`, { count: interval });
}

/** A summary of a rule for people ("Weekly on Monday, Wednesday, 4 times"), or the rule itself if it's unusual. */
export function describeRule(rrule: string | null, start: string): string {
  if (!rrule) return t("repeat.none");
  const repeat = repeatFromRule(rrule, start);
  if (repeat.kind === "none" || repeat.kind === "custom") return t("describe.custom", { rule: rrule });
  let text = repeat.interval > 1 ? t("describe.every", { count: repeat.interval, unit: unitName(repeat.kind, repeat.interval) }) : t(`repeat.${repeat.kind}`);
  if (repeat.kind === "WEEKLY") {
    const days = [...repeat.weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    text = t("describe.weeklyOn", { rule: text, days: days.map((d) => weekdayName(d)).join(t("describe.listSeparator")) });
  }
  if (repeat.kind === "MONTHLY") {
    text =
      repeat.monthly === "weekday"
        ? t("describe.onThe", { rule: text, ordinal: ordinalName(ordinalInMonth(start)), weekday: weekdayName(weekdayOf(start)) })
        : t("describe.onDay", { rule: text, day: Number(start.slice(8)) });
  }
  if (repeat.ends === "count") text = t("describe.times", { rule: text, count: repeat.count });
  if (repeat.ends === "until" && repeat.until) {
    const until = new Date(`${repeat.until}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    text = t("describe.until", { rule: text, date: until });
  }
  return text;
}

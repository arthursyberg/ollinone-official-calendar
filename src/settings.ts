import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { viewSettings } from "./db/schema.ts";
import type { User } from "./sessions.ts";
import { canonicalTimeZone } from "./time.ts";

/**
 * A User's view settings: which day weeks start on (0 is Sunday), whether
 * weekends show, working hours (`HH:MM`, `end` up to `24:00`, and the
 * working days), an optional second time zone and how many days the custom
 * view shows. Every view in the browser app follows them. Also whether
 * others may see the User's free/busy (`src/free-busy.ts`).
 */
export interface ViewSettings {
  weekStart: number;
  showWeekends: boolean;
  workingHours: { start: string; end: string; days: number[] };
  secondTimeZone: string | null;
  customDays: number;
  /** Whether other Users see this User's busy blocks and working hours (Find a time). */
  shareFreeBusy: boolean;
}

export interface Settings {
  /** `locale` (a BCP 47 tag, the browser's language) picks the default week start until the User sets one. */
  get(user: Pick<User, "sub">, locale?: string | null): Promise<ViewSettings>;
  /** Applies `changes` on top of the User's current settings. */
  update(user: User, changes: Partial<ViewSettings>, locale?: string | null): Promise<ViewSettings>;
}

export const DEFAULT_SETTINGS: ViewSettings = {
  weekStart: 1,
  showWeekends: true,
  workingHours: { start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5] },
  secondTimeZone: null,
  customDays: 4,
  shareFreeBusy: true,
};

/**
 * The defaults for a User whose browser speaks `locale`: weeks start on
 * the locale's first day (Sunday in the US, Monday in most of Europe).
 * Without a usable locale, Monday.
 */
export function defaultSettings(locale?: string | null): ViewSettings {
  const weekStart = localeWeekStart(locale);
  return weekStart === null ? DEFAULT_SETTINGS : { ...DEFAULT_SETTINGS, weekStart };
}

/** The first day of the week (0 is Sunday) in a locale, or null. */
function localeWeekStart(locale?: string | null): number | null {
  if (!locale) return null;
  try {
    const l = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?(): { firstDay: number }; weekInfo?: { firstDay: number } };
    const firstDay = (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay;
    return typeof firstDay === "number" ? firstDay % 7 : null;
  } catch {
    return null;
  }
}

/** The browser's preferred language from an `Accept-Language` header (`en-US,en;q=0.9` → `en-US`), or null. */
export function preferredLocale(acceptLanguage: string | undefined): string | null {
  const first = acceptLanguage?.split(",")[0]?.split(";")[0]?.trim();
  if (!first || first === "*") return null;
  try {
    return Intl.getCanonicalLocales(first)[0] ?? null;
  } catch {
    return null;
  }
}

const CUSTOM_DAYS = { min: 2, max: 14 };
const HH_MM = /^([01]\d|2[0-4]):([0-5]\d)$/;

type Parsed<T> = { ok: true; value: T } | { ok: false };

/** Reads settings changes from a JSON body: any of the `ViewSettings` fields, each valid on its own. */
export function parseSettingsChanges(body: unknown): Parsed<Partial<ViewSettings>> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false };
  const input = body as Record<string, unknown>;
  const out: Partial<ViewSettings> = {};
  if ("weekStart" in input) {
    if (!isDay(input.weekStart)) return { ok: false };
    out.weekStart = input.weekStart;
  }
  if ("showWeekends" in input) {
    if (typeof input.showWeekends !== "boolean") return { ok: false };
    out.showWeekends = input.showWeekends;
  }
  if ("secondTimeZone" in input) {
    if (input.secondTimeZone === null) out.secondTimeZone = null;
    else {
      const zone = canonicalTimeZone(input.secondTimeZone);
      if (!zone) return { ok: false };
      out.secondTimeZone = zone;
    }
  }
  if ("customDays" in input) {
    const n = input.customDays;
    if (!Number.isInteger(n) || (n as number) < CUSTOM_DAYS.min || (n as number) > CUSTOM_DAYS.max) return { ok: false };
    out.customDays = n as number;
  }
  if ("shareFreeBusy" in input) {
    if (typeof input.shareFreeBusy !== "boolean") return { ok: false };
    out.shareFreeBusy = input.shareFreeBusy;
  }
  if ("workingHours" in input) {
    const hours = input.workingHours as Record<string, unknown> | null;
    if (typeof hours !== "object" || hours === null) return { ok: false };
    const start = minutes(hours.start);
    const end = minutes(hours.end);
    const days = hours.days;
    if (start === null || end === null || end <= start || !Array.isArray(days) || !days.every(isDay)) return { ok: false };
    out.workingHours = { start: hours.start as string, end: hours.end as string, days: [...new Set(days)].sort((a, b) => a - b) };
  }
  return { ok: true, value: out };
}

export function createSettings(db: NodePgDatabase): Settings {
  async function get(user: Pick<User, "sub">, locale?: string | null): Promise<ViewSettings> {
    const [row] = await db.select().from(viewSettings).where(eq(viewSettings.sub, user.sub));
    if (!row) return defaultSettings(locale);
    return {
      weekStart: row.weekStart,
      showWeekends: row.showWeekends,
      workingHours: { start: hhmm(row.workStart), end: hhmm(row.workEnd), days: row.workingDays },
      secondTimeZone: row.secondTimeZone,
      customDays: row.customDays,
      shareFreeBusy: row.shareFreeBusy,
    };
  }

  return {
    get,
    async update(user, changes, locale) {
      // Each field is valid on its own (parseSettingsChanges), and no rule
      // spans fields, so last write wins per request without a lock.
      const next = { ...(await get(user, locale)), ...changes };
      const row = {
        weekStart: next.weekStart,
        showWeekends: next.showWeekends,
        workStart: minutes(next.workingHours.start)!,
        workEnd: minutes(next.workingHours.end)!,
        workingDays: next.workingHours.days,
        secondTimeZone: next.secondTimeZone,
        customDays: next.customDays,
        shareFreeBusy: next.shareFreeBusy,
      };
      await db
        .insert(viewSettings)
        .values({ sub: user.sub, ...row })
        .onConflictDoUpdate({ target: viewSettings.sub, set: row });
      return next;
    },
  };
}

function isDay(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 6;
}

/** Minutes since midnight of `HH:MM` (up to `24:00`), or null. */
function minutes(value: unknown): number | null {
  const match = typeof value === "string" ? value.match(HH_MM) : null;
  if (!match) return null;
  const total = Number(match[1]) * 60 + Number(match[2]);
  return total <= 24 * 60 ? total : null;
}

function hhmm(total: number): string {
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

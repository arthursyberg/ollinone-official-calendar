import { en, type MessageKey } from "./messages/en.ts";

/**
 * Server-written text: pushes, emails and the server-rendered pages
 * (booking, RSVP, signed-out and friends). Every string comes from the
 * English catalog `src/messages/en.ts` through `t`, like the browser app's
 * (`web/src/i18n.ts`); never write user-facing text inline.
 *
 * Dates and times follow the reader's locale when Calendar knows it
 * (`Locale`): a User's is the `Accept-Language` of the browser they last
 * signed in with (`users.locale`), a booker's or outside guest's that of
 * the request (a booker's is kept on the booking for later emails).
 * Unknown (null), they keep Calendar's English formats ("Tuesday, June 16,
 * 2026", "Tue 16 Jun", 24-hour "09:00").
 */
export type { MessageKey };

/** A BCP 47 locale such as `de-DE`, or null when unknown. */
export type Locale = string | null;

/** The catalog's text for `key`, with `{name}` placeholders filled from `params`. */
export function t(key: MessageKey, params: Record<string, string | number> = {}): string {
  return en[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in params ? String(params[name]) : match));
}

/** The preferred language of an `Accept-Language` header (`en-US,en;q=0.9` → `en-US`), or null. */
export function localeFrom(acceptLanguage: string | null | undefined): Locale {
  const first = acceptLanguage?.split(",")[0]?.split(";")[0]?.trim();
  if (!first || first === "*") return null;
  try {
    return Intl.getCanonicalLocales(first)[0] ?? null;
  } catch {
    return null;
  }
}

/** Date and time formats for one reader. */
export interface Formats {
  /** "Tuesday, June 16, 2026". */
  longDate(instant: Date, timeZone: string): string;
  /** "Tue 16 Jun". */
  shortDate(instant: Date, timeZone: string): string;
  /** "09:00". */
  time(instant: Date, timeZone: string): string;
  /** "Jun 16, 2026, 9:00 AM". */
  dateTime(instant: Date, timeZone: string): string;
  /** "Monday", for `day` 0 (Sunday) to 6 as `Date#getDay` counts. */
  weekday(day: number): string;
}

/** The formats for `locale` (Calendar's English ones when it's unknown or unsupported). */
export function formats(locale: Locale): Formats {
  // Not cached: public pages take any Accept-Language.
  return locale && Intl.DateTimeFormat.supportedLocalesOf(locale).length > 0 ? localFormats(locale) : englishFormats();
}

function formatter(locale: string, options: Intl.DateTimeFormatOptions) {
  return (instant: Date, timeZone: string) => new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(instant);
}

/** 1 January 2023 was a Sunday. */
const A_SUNDAY = Date.UTC(2023, 0, 1);

function weekdays(locale: string) {
  const long = formatter(locale, { weekday: "long" });
  return (day: number) => long(new Date(A_SUNDAY + day * 86_400_000), "UTC");
}

function englishFormats(): Formats {
  return {
    longDate: formatter("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" }),
    shortDate: formatter("en-GB", { weekday: "short", day: "numeric", month: "short" }),
    time: formatter("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
    dateTime: formatter("en-US", { dateStyle: "medium", timeStyle: "short" }),
    weekday: weekdays("en-US"),
  };
}

function localFormats(locale: string): Formats {
  return {
    longDate: formatter(locale, { weekday: "long", year: "numeric", month: "long", day: "numeric" }),
    shortDate: formatter(locale, { weekday: "short", day: "numeric", month: "short" }),
    time: formatter(locale, { timeStyle: "short" }),
    dateTime: formatter(locale, { dateStyle: "medium", timeStyle: "short" }),
    weekday: weekdays(locale),
  };
}

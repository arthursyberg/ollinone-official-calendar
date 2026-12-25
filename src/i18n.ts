import { en, type MessageKey } from "./messages/en.ts";

/**
 * Server-written text: the server-rendered pages (signed-out, sign-in
 * failed, starting). Every string comes from the English catalog
 * `src/messages/en.ts` through `t`, like the browser app's
 * (`web/src/i18n.ts`); never write user-facing text inline.
 *
 * `localeFrom` reads a browser's `Accept-Language`; a User's is kept as
 * `users.locale` at sign-in.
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

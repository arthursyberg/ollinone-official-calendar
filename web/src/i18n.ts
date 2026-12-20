/**
 * The translation catalog: every string the browser app shows goes
 * through `t(key, params)`; only English exists (`messages/en.ts`).
 * `{name}` in a message is replaced by `params.name` (numbers formatted
 * for the browser's locale); a message with plural forms picks one by
 * `params.count` (`Intl.PluralRules`).
 *
 * For translators and tests, `localStorage["calendar.pseudoLocale"] = "1"`
 * wraps every message in ⟦ ⟧, so text that skipped the catalog stands out.
 */
import { en, type Plural } from "./messages/en.ts";

export type MessageKey = keyof typeof en;
export type Params = Record<string, string | number>;

const pseudo = (() => {
  try {
    return localStorage.getItem("calendar.pseudoLocale") === "1";
  } catch {
    return false;
  }
})();

const plurals = new Intl.PluralRules();
const numbers = new Intl.NumberFormat();

export function t(key: MessageKey, params?: Params): string {
  const message: string | Plural = en[key];
  let text: string;
  if (typeof message === "string") text = message;
  else {
    const form = plurals.select(Number(params?.count ?? 0));
    text = message[form] ?? message.other;
  }
  if (params) {
    text = text.replace(/\{(\w+)\}/g, (whole, name: string) => {
      const value = params[name];
      if (value === undefined) return whole;
      return typeof value === "number" ? numbers.format(value) : value;
    });
  }
  return pseudo ? `⟦${text}⟧` : text;
}

/** A number formatted for the browser's locale. */
export function formatNumber(n: number): string {
  return numbers.format(n);
}

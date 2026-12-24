import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { t } from "./i18n.ts";

/**
 * Server-rendered pages: the few that exist outside the browser app. Every
 * value is escaped by `html`; every string comes from the catalog (`t`).
 */
export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

/** The browser app's warm look, small enough to inline (these pages load nothing else). */
const STYLE = `
:root { color-scheme: light dark; --bg: #f4eee6; --card: #fffdf9; --ink: #2b2420; --ink-2: #6f625a; --line: #e6dccf; --accent: #b4472f; }
@media (prefers-color-scheme: dark) { :root { --bg: #171310; --card: #221d19; --ink: #f2ebe3; --ink-2: #a89a8d; --line: #3a322c; --accent: #e8836a; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: var(--bg); color: var(--ink); font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
main { width: min(440px, 100%); padding: 36px 34px 30px; background: var(--card); border: 1px solid var(--line); border-radius: 22px; box-shadow: 0 1px 2px rgb(60 40 20 / 6%), 0 18px 48px -14px rgb(60 40 20 / 20%); }
.mark { width: 44px; height: 44px; margin-bottom: 18px; border-radius: 13px; display: grid; place-items: center; background: var(--accent); color: #fff; }
h1 { margin: 0 0 8px; font: 600 25px/1.2 ui-serif, Georgia, serif; letter-spacing: -0.01em; }
p { margin: 0 0 12px; color: var(--ink-2); }
a, button { display: inline-flex; align-items: center; height: 40px; margin-top: 10px; padding: 0 18px; border: 0; border-radius: 999px; background: var(--accent); color: #fff; font: inherit; font-weight: 650; text-decoration: none; cursor: pointer; }
a:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
strong { color: var(--ink); }
`;

const MARK = html`<div class="mark" aria-hidden="true">
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" /></svg>
</div>`;

export function layout(title: string, body: Html, head: Html | string = ""): Html {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content="#c8553d" />
        <title>${title}</title>
        <style>
          ${raw(STYLE)}
        </style>
        ${head}
      </head>
      <body>
        <main>${MARK}${body}</main>
      </body>
    </html>`;
}

/** Fallback home page when the browser app (web/dist/) isn't built: who is signed in. */
export function homePage(username: string): Html {
  return layout(
    t("common.calendar"),
    html`<h1>${t("common.calendar")}</h1>
      <p>${t("pages.signedInAs")} <strong data-username>${username}</strong></p>`,
  );
}

export function signInFailedPage(): Html {
  return layout(
    t("pages.signInFailedTitle"),
    html`<h1>${t("pages.signInFailedTitle")}</h1>
      <p>${t("pages.signInFailedText")}</p>
      <p><a href="/auth/sign-in?return_to=%2F">${t("pages.signInAgain")}</a></p>`,
  );
}

export function hubUnavailablePage(): Html {
  return layout(
    t("pages.hubUnavailableTitle"),
    html`<h1>${t("pages.hubUnavailableTitle")}</h1>
      <p>${t("pages.hubUnavailableText")}</p>`,
  );
}

export function startingPage(): Html {
  return layout(
    t("pages.startingTitle"),
    html`<h1>${t("pages.startingTitle")}</h1>
      <p>${t("pages.startingText")}</p>`,
  );
}

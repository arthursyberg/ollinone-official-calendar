import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { t } from "./i18n.ts";

/**
 * Server-rendered pages: the few that exist outside the browser app. Every
 * value is escaped by `html`; every string comes from the catalog (`t`).
 */
export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

/** The browser app's studio-paper look, small enough to inline (these pages load nothing else). */
const STYLE = `
:root { color-scheme: light dark; --bg: #eef0f3; --card: #ffffff; --ink: #141a24; --ink-2: #485164; --line: #d0d5dd; --accent: #2f45c8; --on-accent: #fff; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1015; --card: #151a21; --ink: #e8ecf2; --ink-2: #aab3c1; --line: #313a47; --accent: #8d9dff; --on-accent: #0b0f2a; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: var(--bg); color: var(--ink); font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { width: min(440px, 100%); padding: 34px 32px 28px; background: var(--card); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 1px 2px rgb(16 24 40 / 6%); overflow-wrap: break-word; }
@media (max-width: 480px) { body { padding: 16px; } main { padding: 24px 20px; } }
.mark { position: relative; width: 34px; height: 36px; margin-bottom: 20px; border-radius: 5px; background: linear-gradient(var(--accent) 0 11px, var(--ink) 11px); }
.mark svg { display: none; }
.mark::before, .mark::after { content: ""; position: absolute; top: -3px; width: 3px; height: 8px; border-radius: 2px; background: var(--ink); box-shadow: 0 0 0 2px var(--card); }
.mark::before { left: 9px; }
.mark::after { right: 9px; }
h1 { margin: 0 0 8px; font: 500 26px/1.2 "Iowan Old Style", ui-serif, Georgia, serif; letter-spacing: -0.015em; }
p { margin: 0 0 12px; color: var(--ink-2); }
a, button { display: inline-flex; align-items: center; height: 36px; margin-top: 10px; padding: 0 16px; border: 0; border-radius: 5px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
a:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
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
        <meta name="theme-color" content="#141a45" />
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

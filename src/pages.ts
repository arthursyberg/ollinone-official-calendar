import { html } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { t } from "./i18n.ts";

/**
 * Server-rendered pages: the few that exist outside the browser app. Every
 * value is escaped by `html`; every string comes from the catalog (`t`).
 */
export type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

export function layout(title: string, body: Html, head: Html | string = ""): Html {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title}</title>
        ${head}
      </head>
      <body>
        ${body}
      </body>
    </html>`;
}

/** Fallback home page when the browser app (web/dist/) isn't built: who is signed in, and Sign out. */
export function homePage(username: string): Html {
  return layout(
    t("common.calendar"),
    html`<header>
      <h1>${t("common.calendar")}</h1>
      <p>${t("pages.signedInAs")} <strong data-username>${username}</strong></p>
      <form method="post" action="/auth/sign-out"><button>${t("pages.signOut")}</button></form>
    </header>`,
  );
}

/** Shown at `/` after sign-out. Never redirects into sign-in on its own. */
/** `hubUnreachable`: sign-out ended Calendar's sessions but couldn't tell the Hub. */
export function signedOutPage(options: { hubUnreachable?: boolean } = {}): Html {
  return layout(
    t("pages.signedOutTitle"),
    html`<h1>${t("pages.signedOutHeading")}</h1>
      <p>${t("pages.stillSignedInToHub")}</p>
      ${options.hubUnreachable ? html`<p>${t("pages.signedOutHubUnreachable")}</p>` : ""}
      <p><a href="/auth/sign-in?return_to=%2F">${t("pages.signInAgain")}</a></p>`,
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

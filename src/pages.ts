import { html } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";

/**
 * Server-rendered pages: the few that exist outside the browser app. Every
 * value is escaped by `html`.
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
    "Calendar",
    html`<header>
      <h1>Calendar</h1>
      <p>Signed in as <strong data-username>${username}</strong></p>
      <form method="post" action="/auth/sign-out"><button>Sign out</button></form>
    </header>`,
  );
}

/** Shown at `/` after sign-out. Never redirects into sign-in on its own. */
/** `hubUnreachable`: sign-out ended Calendar's sessions but couldn't tell the Hub. */
export function signedOutPage(options: { hubUnreachable?: boolean } = {}): Html {
  return layout(
    "Signed out of Calendar",
    html`<h1>You're signed out of Calendar</h1>
      <p>You're still signed in to your Hub.</p>
      ${options.hubUnreachable ? html`<p>Calendar couldn't reach your Hub just now, but you're signed out of Calendar in every browser.</p>` : ""}
      <p><a href="/auth/sign-in?return_to=%2F">Sign in again</a></p>`,
  );
}

export function signInFailedPage(): Html {
  return layout(
    "Sign-in didn't work",
    html`<h1>Sign-in didn't work</h1>
      <p>Your Hub didn't complete the sign-in. Please try again.</p>
      <p><a href="/auth/sign-in?return_to=%2F">Sign in again</a></p>`,
  );
}

export function hubUnavailablePage(): Html {
  return layout(
    "Can't reach your Hub",
    html`<h1>Can't reach your Hub</h1>
      <p>Calendar needs your Hub to sign you in. Please try again in a moment.</p>`,
  );
}

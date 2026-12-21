import { Hono, type Context } from "hono";
import { html, raw } from "hono/html";
import type { Clock } from "./clock.ts";
import type { GuestResponse } from "./guests.ts";
import type { OutsideGuests, RsvpView } from "./outside-guests.ts";
import { localeFrom, t, type MessageKey } from "./i18n.ts";
import { layout, type Html } from "./pages.ts";
import { clientIp, createRateLimiter } from "./rate-limit.ts";

/**
 * The public guest RSVP link, `/rsvp/<token>` (#18): one of the few routes
 * without a session (spec "Public routes"). The token is the guest's only
 * credential and shows only its own event. `GET` shows the event and the
 * guest's answer (it never changes anything: mail scanners open links);
 * `POST` (an HTML form, `response=accepted|declined|tentative`) answers and
 * redirects back (303). A form is fine here though the JSON API refuses
 * them: there is no cookie to ride on, only the token in the URL.
 *
 * Rate limited per IP (`PER_IP`) and per token (`PER_TOKEN`) over
 * `WINDOW_MS`, GET and POST alike, unknown tokens included: 429 with
 * `Retry-After`. Pages are `no-store`, `no-referrer` (the token is in the
 * URL), not indexed and not framed.
 */
export const PER_IP = 100;
export const PER_TOKEN = 30;
export const WINDOW_MS = 10 * 60 * 1000;

const ANSWERS = ["accepted", "declined", "tentative"] as const;

export function rsvpRoutes(deps: { outside: OutsideGuests; clock: Clock }): Hono {
  const byIp = createRateLimiter(deps.clock, { limit: PER_IP, windowMs: WINDOW_MS });
  const byToken = createRateLimiter(deps.clock, { limit: PER_TOKEN, windowMs: WINDOW_MS });
  const routes = new Hono();

  routes.use("/:token", async (c, next) => {
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer");
    c.header("x-robots-tag", "noindex");
    c.header("x-frame-options", "DENY");
    c.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
    const ip = `ip:${clientIp(c)}`;
    const token = `token:${c.req.param("token")}`;
    const ipOk = byIp.hit(ip);
    const tokenOk = byToken.hit(token);
    if (!ipOk || !tokenOk) {
      c.header("retry-after", String(Math.max(ipOk ? 0 : byIp.retryAfter(ip), tokenOk ? 0 : byToken.retryAfter(token))));
      return c.html(tooManyPage(), 429);
    }
    await next();
  });

  routes.get("/:token", async (c) => {
    const view = await deps.outside.byToken(c.req.param("token"), localeFrom(c.req.header("accept-language")));
    return view ? c.html(rsvpPage(view)) : notFound(c);
  });

  routes.post("/:token", async (c) => {
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const response = form.response;
    if (!ANSWERS.includes(response as never)) {
      const view = await deps.outside.byToken(c.req.param("token"), localeFrom(c.req.header("accept-language")));
      return view ? c.html(rsvpPage(view), 400) : notFound(c);
    }
    const view = await deps.outside.answer(c.req.param("token"), response as (typeof ANSWERS)[number]);
    if (!view) return notFound(c);
    return c.redirect(`/rsvp/${c.req.param("token")}`, 303);
  });

  return routes;
}

function notFound(c: Context) {
  return c.html(
    page(
      t("common.linkNotFoundTitle"),
      html`<h1>${t("common.linkNotFoundHeading")}</h1>
        <p>${t("rsvp.notFoundText")}</p>`,
    ),
    404,
  );
}

function tooManyPage(): Html {
  return page(
    t("common.tooManyTitle"),
    html`<h1>${t("common.tooManyTitle")}</h1>
      <p>${t("common.tooManyText")}</p>`,
  );
}

const STATUS: Record<GuestResponse, MessageKey> = {
  needsAction: "rsvp.needsAction",
  accepted: "rsvp.accepted",
  declined: "rsvp.declined",
  tentative: "rsvp.tentative",
};

const BUTTONS: Record<(typeof ANSWERS)[number], MessageKey> = { accepted: "rsvp.yes", declined: "rsvp.no", tentative: "rsvp.maybe" };

function rsvpPage({ email, response, event }: RsvpView): Html {
  return page(
    event.title,
    html`<main>
      <h1>${event.title}</h1>
      ${event.organizer ? html`<p>${t("rsvp.organizedBy", { organizer: event.organizer })}</p>` : ""}
      <dl>
        <dt>${t("rsvp.when")}</dt>
        <dd>${event.when}</dd>
        ${event.repeats ? html`<dt>${t("rsvp.repeats")}</dt><dd>${event.repeats}</dd>` : ""}
        ${event.next.length > 0 ? html`<dt>${t("rsvp.next")}</dt><dd><ul>${event.next.map((n) => html`<li>${n}</li>`)}</ul></dd>` : ""}
        ${event.location ? html`<dt>${t("rsvp.where")}</dt><dd>${event.location}</dd>` : ""}
      </dl>
      ${event.description ? html`<p class="description">${event.description}</p>` : ""}
      <section aria-labelledby="answer-heading">
        <h2 id="answer-heading">${t("rsvp.willYouGo")}</h2>
        <p role="status" data-response="${response}">${t(STATUS[response])}</p>
        <form method="post">
          ${ANSWERS.map(
            (a) => html`<button name="response" value="${a}" aria-pressed="${a === response ? "true" : "false"}">${t(BUTTONS[a])}</button> `,
          )}
        </form>
        <p class="small">${t("rsvp.invitedAs", { email })}</p>
      </section>
    </main>`,
  );
}

const STYLE = `
:root { color-scheme: light dark; --fg: #1d1d1f; --bg: #fff; --muted: #4a4a4f; --accent: #0b57d0; --on-accent: #fff; --line: #c4c7c5; }
@media (prefers-color-scheme: dark) { :root { --fg: #e8eaed; --bg: #1f1f1f; --muted: #c4c7c5; --accent: #a8c7fa; --on-accent: #062e6f; --line: #5f6368; } }
body { font: 16px/1.5 system-ui, sans-serif; color: var(--fg); background: var(--bg); margin: 0; padding: 1.5rem; }
main { max-width: 40rem; margin: 0 auto; }
dt { font-weight: 600; } dd { margin: 0 0 0.5rem; } dd ul { margin: 0; padding-left: 1.2rem; }
.description { white-space: pre-wrap; }
.small { color: var(--muted); font-size: 0.875rem; }
button { font: inherit; min-height: 44px; min-width: 5rem; margin-right: 0.5rem; border-radius: 22px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); cursor: pointer; }
button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
button:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
`;

function page(title: string, body: Html): Html {
  return layout(t("common.pageTitle", { title }), body, html`<meta name="robots" content="noindex" /><style>${raw(STYLE)}</style>`);
}

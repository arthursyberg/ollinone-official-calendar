import { Hono, type Context, type MiddlewareHandler } from "hono";
import { html, raw } from "hono/html";
import { parseBookingRequest, type BookerView, type BookingPages, type PublicPage } from "./booking-pages.ts";
import type { Clock } from "./clock.ts";
import { layout, type Html } from "./pages.ts";
import { clientIp, createRateLimiter, type RateLimiter } from "./rate-limit.ts";
import { canonicalTimeZone, DAY_MS, parseDate, startOfDateIn, wallTime } from "./time.ts";

/**
 * The public booking routes (#19), without a session (spec "Public
 * routes"), like `/rsvp` (`src/rsvp.ts`):
 *
 * - `GET /book/<token>?duration=&from=YYYY-MM-DD&tz=`: the page's free
 *   slots, `DAYS_SHOWN` days from `from` (default today), grouped by day
 *   in the zone `tz` (default the page's). Nothing but the slots, the
 *   page's title and description shows. Unknown and turned-off pages are
 *   the same 404.
 * - `GET /book/<token>/slot?duration=&start=&tz=`: the form for one slot
 *   (name; email only when mail is set up; a note).
 * - `POST /book/<token>`: books it (an HTML form: no cookie is involved),
 *   303 to the booker's link `/booking/<token>`; 409 with the page again
 *   when the slot was taken meanwhile.
 * - `GET /booking/<token>` shows the booking; `POST /booking/<token>/cancel`
 *   cancels it (until it begins) and redirects back.
 *
 * GETs never change anything. Rate limited per IP (`PER_IP`, both
 * prefixes together), per page link (`PER_PAGE` requests, of which
 * `PER_PAGE_BOOKINGS` bookings) and per booking link (`PER_BOOKING`), over
 * `WINDOW_MS`: 429 with `Retry-After`. Pages are `no-store`,
 * `no-referrer`, not indexed, not framed, with a strict CSP.
 */
export const PER_IP = 100;
export const PER_PAGE = 300;
export const PER_PAGE_BOOKINGS = 20;
export const PER_BOOKING = 30;
export const WINDOW_MS = 10 * 60 * 1000;
export const DAYS_SHOWN = 14;

export function bookRoutes(deps: { bookingPages: BookingPages; clock: Clock; mail: boolean }): Hono {
  const { bookingPages } = deps;
  const byIp = createRateLimiter(deps.clock, { limit: PER_IP, windowMs: WINDOW_MS });
  const byPage = createRateLimiter(deps.clock, { limit: PER_PAGE, windowMs: WINDOW_MS });
  const bookingsByPage = createRateLimiter(deps.clock, { limit: PER_PAGE_BOOKINGS, windowMs: WINDOW_MS });
  const byBooking = createRateLimiter(deps.clock, { limit: PER_BOOKING, windowMs: WINDOW_MS });
  const routes = new Hono();

  function limit(perToken: RateLimiter, extra?: (c: Context) => RateLimiter | null): MiddlewareHandler {
    return async (c, next) => {
      c.header("cache-control", "no-store");
      c.header("referrer-policy", "no-referrer");
      c.header("x-robots-tag", "noindex");
      c.header("x-frame-options", "DENY");
      c.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
      const checks: [RateLimiter, string][] = [
        [byIp, `ip:${clientIp(c)}`],
        [perToken, `token:${c.req.param("token")}`],
      ];
      const more = extra?.(c);
      if (more) checks.push([more, `token:${c.req.param("token")}`]);
      const over = checks.filter(([limiter, key]) => !limiter.hit(key));
      if (over.length > 0) {
        c.header("retry-after", String(Math.max(...over.map(([limiter, key]) => limiter.retryAfter(key)))));
        return c.html(tooManyPage(), 429);
      }
      await next();
    };
  }

  const pageLimits = limit(byPage, (c) => (c.req.method === "POST" ? bookingsByPage : null));
  routes.use("/book/:token", pageLimits);
  routes.use("/book/:token/*", pageLimits);
  routes.use("/booking/:token", limit(byBooking));
  routes.use("/booking/:token/*", limit(byBooking));

  /** The zone to show times in: `tz` if it's one, else the page's. */
  function zoneOf(c: Context, page: PublicPage): string {
    return canonicalTimeZone(c.req.query("tz")) ?? page.timeZone;
  }

  function durationOf(c: Context, page: PublicPage): number {
    const asked = Number(c.req.query("duration"));
    return page.durations.includes(asked) ? asked : page.durations[0]!;
  }

  routes.get("/book/:token", async (c) => {
    const page = await bookingPages.publicPage(c.req.param("token"));
    if (!page) return notFound(c);
    const zone = zoneOf(c, page);
    const duration = durationOf(c, page);
    const today = new Date(Math.floor(wallTime(deps.clock.now(), zone) / DAY_MS) * DAY_MS);
    const asked = parseDate(c.req.query("from"));
    const from = asked && asked > today ? asked : today;
    const range = { start: startOfDateIn(from, zone), end: startOfDateIn(new Date(from.getTime() + DAYS_SHOWN * DAY_MS), zone) };
    const slots = await bookingPages.slots(page, duration, range);
    return c.html(slotsPage({ page, zone, duration, from, today, slots, more: range.end < page.latest }));
  });

  routes.get("/book/:token/slot", async (c) => {
    const page = await bookingPages.publicPage(c.req.param("token"));
    if (!page) return notFound(c);
    const zone = zoneOf(c, page);
    const duration = durationOf(c, page);
    const start = new Date(c.req.query("start") ?? "");
    const free =
      !Number.isNaN(start.getTime()) &&
      (await bookingPages.slots(page, duration, { start, end: new Date(start.getTime() + 1) })).some((s) => s.getTime() === start.getTime());
    if (!free) return c.html(takenPage(page, zone, duration), 409);
    return c.html(formPage({ page, zone, duration, start, mail: deps.mail }));
  });

  routes.post("/book/:token", async (c) => {
    const page = await bookingPages.publicPage(c.req.param("token"));
    if (!page) return notFound(c);
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const zone = canonicalTimeZone(form.tz) ?? page.timeZone;
    const request = parseBookingRequest(form, page.durations, deps.mail);
    if (request === null) return c.html(takenPage(page, zone, page.durations[0]!), 400);
    if (typeof request === "string") {
      const start = new Date(String(form.start));
      const duration = Number(form.duration);
      const problem = request === "invalid-name" ? "Please enter your name." : "Please enter a valid email address, or leave it empty.";
      return c.html(formPage({ page, zone, duration, start, mail: deps.mail, problem, values: form }), 400);
    }
    const booked = await bookingPages.book(page, request);
    if (booked === "taken") return c.html(takenPage(page, zone, request.durationMinutes), 409);
    const tz = zone !== page.timeZone ? `?tz=${encodeURIComponent(zone)}` : "";
    return c.redirect(`/booking/${booked.token}${tz}`, 303);
  });

  routes.get("/booking/:token", async (c) => {
    const view = await bookingPages.bookingByToken(c.req.param("token"));
    if (!view) return notFound(c);
    return c.html(bookingPage(c.req.param("token"), view,canonicalTimeZone(c.req.query("tz")) ?? view.timeZone));
  });

  routes.post("/booking/:token/cancel", async (c) => {
    const result = await bookingPages.cancel(c.req.param("token"));
    if (result === null) return notFound(c);
    const tz = canonicalTimeZone(c.req.query("tz"));
    return c.redirect(`/booking/${c.req.param("token")}${tz ? `?tz=${encodeURIComponent(tz)}` : ""}`, 303);
  });

  return routes;
}

function notFound(c: Context) {
  return c.html(
    publicLayout(
      "Link not found",
      html`<main>
        <h1>This link doesn't work</h1>
        <p>The booking page may have been turned off or its link changed. Ask the person who shared it for a new link.</p>
      </main>`,
    ),
    404,
  );
}

function tooManyPage(): Html {
  return publicLayout(
    "Too many requests",
    html`<main>
      <h1>Too many requests</h1>
      <p>Please wait a few minutes and try again.</p>
    </main>`,
  );
}

function dateIn(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone }).format(date);
}

function timeIn(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(date);
}

function minutesText(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
  if (minutes > 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${minutes} minutes`;
}

function query(params: Record<string, string | number | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
  return q.toString();
}

function zoneForm(page: PublicPage, zone: string, hidden: Record<string, string | number>): Html {
  const zones = Intl.supportedValuesOf("timeZone");
  if (!zones.includes(zone)) zones.unshift(zone);
  return html`<form method="get" class="zone">
    ${Object.entries(hidden).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}" />`)}
    <label for="tz">Times are shown in</label>
    <select id="tz" name="tz">
      ${zones.map((z) => html`<option value="${z}" ${z === zone ? "selected" : ""}>${z.replace(/_/g, " ")}</option>`)}
    </select>
    <button>Change time zone</button>
  </form>`;
}

function header(page: PublicPage): Html {
  return html`<h1>${page.title}</h1>
    ${page.description ? html`<p class="description">${page.description}</p>` : ""}`;
}

function slotsPage(input: { page: PublicPage; zone: string; duration: number; from: Date; today: Date; slots: Date[]; more: boolean }): Html {
  const { page, zone, duration, from, today, slots } = input;
  const base = `/book/${page.token}`;
  const tz = zone !== page.timeZone ? zone : undefined;
  const byDay = new Map<number, Date[]>();
  for (const s of slots) {
    const day = Math.floor(wallTime(s, zone) / DAY_MS) * DAY_MS;
    byDay.set(day, [...(byDay.get(day) ?? []), s]);
  }
  const earlier = from > today ? new Date(Math.max(today.getTime(), from.getTime() - DAYS_SHOWN * DAY_MS)) : null;
  const later = input.more ? new Date(from.getTime() + DAYS_SHOWN * DAY_MS) : null;
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return publicLayout(
    page.title,
    html`<main>
      ${header(page)}
      ${page.durations.length > 1
        ? html`<nav aria-label="Length">
            <h2>How long?</h2>
            <ul class="choices">
              ${page.durations.map(
                (d) =>
                  html`<li><a href="${base}?${query({ duration: d, from: iso(from), tz })}" ${d === duration ? raw('aria-current="true"') : ""}>${minutesText(d)}</a></li>`,
              )}
            </ul>
          </nav>`
        : html`<p>${minutesText(duration)}</p>`}
      ${zoneForm(page, zone, { duration, from: iso(from) })}
      <section aria-labelledby="slots-heading">
        <h2 id="slots-heading">Pick a time</h2>
        ${byDay.size === 0 ? html`<p>No free times in these days.</p>` : ""}
        ${[...byDay].map(
          ([day, starts]) => html`<h3>${dateIn(new Date(day), "UTC")}</h3>
            <ul class="slots">
              ${starts.map((s) => html`<li><a href="${base}/slot?${query({ duration, start: s.toISOString(), tz })}">${timeIn(s, zone)}</a></li>`)}
            </ul>`,
        )}
      </section>
      <nav aria-label="Dates" class="pager">
        ${earlier ? html`<a href="${base}?${query({ duration, from: iso(earlier), tz })}">Earlier dates</a>` : ""}
        ${later ? html`<a href="${base}?${query({ duration, from: iso(later), tz })}">Later dates</a>` : ""}
      </nav>
    </main>`,
  );
}

function when(start: Date, durationMinutes: number, zone: string): string {
  const end = new Date(start.getTime() + durationMinutes * 60_000);
  return `${dateIn(start, zone)}, ${timeIn(start, zone)} – ${timeIn(end, zone)} (${zone})`;
}

function formPage(input: {
  page: PublicPage;
  zone: string;
  duration: number;
  start: Date;
  mail: boolean;
  problem?: string;
  values?: Record<string, unknown>;
}): Html {
  const { page, zone, duration, start, values = {} } = input;
  const value = (k: string) => (typeof values[k] === "string" ? (values[k] as string) : "");
  const back = `/book/${page.token}?${query({ duration, tz: zone !== page.timeZone ? zone : undefined })}`;
  return publicLayout(
    page.title,
    html`<main>
      ${header(page)}
      <h2>${when(start, duration, zone)}</h2>
      ${input.problem ? html`<p role="alert" class="problem">${input.problem}</p>` : ""}
      <form method="post" action="/book/${page.token}">
        <input type="hidden" name="start" value="${start.toISOString()}" />
        <input type="hidden" name="duration" value="${duration}" />
        <input type="hidden" name="tz" value="${zone}" />
        <p><label for="name">Your name</label><br /><input id="name" name="name" required maxlength="200" autocomplete="name" value="${value("name")}" /></p>
        ${input.mail
          ? html`<p>
              <label for="email">Your email (optional, for a confirmation)</label><br /><input
                id="email"
                name="email"
                type="email"
                maxlength="254"
                autocomplete="email"
                value="${value("email")}"
              />
            </p>`
          : ""}
        <p><label for="note">Anything to add? (optional)</label><br /><textarea id="note" name="note" maxlength="2000" rows="3">${value("note")}</textarea></p>
        <p><button class="primary">Book</button> <a href="${back}">Pick another time</a></p>
      </form>
    </main>`,
  );
}

function takenPage(page: PublicPage, zone: string, duration: number): Html {
  const back = `/book/${page.token}?${query({ duration, tz: zone !== page.timeZone ? zone : undefined })}`;
  return publicLayout(
    page.title,
    html`<main>
      ${header(page)}
      <p role="alert">That time isn't available any more.</p>
      <p><a href="${back}">Pick another time</a></p>
    </main>`,
  );
}

const STATUS: Record<BookerView["status"], string> = {
  pending: "Waiting for confirmation. You'll get the answer here.",
  confirmed: "Booked.",
  declined: "This request was declined.",
  cancelled: "This booking is cancelled.",
};

function bookingPage(token: string, view: BookerView, zone: string): Html {
  const minutes = Math.round((view.end.getTime() - view.start.getTime()) / 60_000);
  return publicLayout(
    view.title,
    html`<main>
      <h1>${view.title}</h1>
      <p role="status" data-status="${view.status}">${STATUS[view.status]}</p>
      <dl>
        <dt>When</dt>
        <dd>${when(view.start, minutes, zone)}</dd>
        <dt>Name</dt>
        <dd>${view.name}</dd>
      </dl>
      ${view.cancellable
        ? html`<form method="post" action="/booking/${token}/cancel${zone !== view.timeZone ? `?tz=${encodeURIComponent(zone)}` : ""}">
            <button>Cancel booking</button>
          </form>`
        : ""}
      <p class="small">No account needed: this link is yours, so please don't share it.</p>
    </main>`,
  );
}

const STYLE = `
:root { color-scheme: light dark; --fg: #1d1d1f; --bg: #fff; --muted: #4a4a4f; --accent: #0b57d0; --on-accent: #fff; --line: #c4c7c5; --problem: #b3261e; }
@media (prefers-color-scheme: dark) { :root { --fg: #e8eaed; --bg: #1f1f1f; --muted: #c4c7c5; --accent: #a8c7fa; --on-accent: #062e6f; --line: #5f6368; --problem: #f2b8b5; } }
body { font: 16px/1.5 system-ui, sans-serif; color: var(--fg); background: var(--bg); margin: 0; padding: 1.5rem; }
main { max-width: 40rem; margin: 0 auto; }
a { color: var(--accent); }
dt { font-weight: 600; } dd { margin: 0 0 0.5rem; }
.description { white-space: pre-wrap; }
.small { color: var(--muted); font-size: 0.875rem; }
.problem { color: var(--problem); }
ul.slots, ul.choices { list-style: none; padding: 0; display: flex; flex-wrap: wrap; gap: 0.5rem; }
ul.slots a, ul.choices a { display: inline-block; min-width: 4.5rem; min-height: 44px; line-height: 44px; text-align: center; border: 1px solid var(--line); border-radius: 8px; text-decoration: none; padding: 0 0.5rem; }
ul.choices a[aria-current="true"] { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
.pager { display: flex; gap: 1rem; margin-top: 1rem; }
.zone { margin: 1rem 0; } .zone select { max-width: 100%; }
input, textarea, select { font: inherit; color: var(--fg); background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: 0.4rem; max-width: 100%; box-sizing: border-box; }
input:not([type=hidden]), textarea { width: 100%; }
button { font: inherit; min-height: 44px; padding: 0 1rem; border-radius: 22px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); cursor: pointer; }
button.primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
a:focus-visible, button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
`;

function publicLayout(title: string, body: Html): Html {
  return layout(`${title} - Calendar`, body, html`<meta name="robots" content="noindex" /><style>${raw(STYLE)}</style>`);
}

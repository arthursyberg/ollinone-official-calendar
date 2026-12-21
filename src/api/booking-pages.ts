import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseBookingPage, type BookingPageInput, type BookingPages } from "../booking-pages.ts";
import { jsonBody } from "./events.ts";

const NOT_FOUND = { error: "not_found" } as const;
const INVALID = { error: "invalid_booking_page" } as const;

/**
 * Booking pages (#19), the signed-in User's own (see `src/booking-pages.ts`).
 *
 * Booking page JSON: `{ id, title, description, durations: [minutes],
 * windows: [{ day, start: "HH:MM", end: "HH:MM" }], timeZone, bufferBefore,
 * bufferAfter, minimumNotice (minutes), horizonDays, calendarIds,
 * calendarId, requiresApproval, enabled, url }`. `day` counts as
 * `Date#getDay` (0 is Sunday); windows are on `timeZone`'s wall clock.
 * `calendarIds`: the calendars whose busy time keeps slots off (any the
 * User sees; null or absent at creation: the default calendar);
 * `calendarId`: where bookings land (one the User edits; null: the default
 * calendar). `url` is the public link.
 *
 * - `GET /api/booking-pages` → `{ bookingPages }`; `POST` (needs `title`,
 *   `durations`, `windows`, `horizonDays`; `timeZone` defaults to the
 *   User's) → 201; `GET|PATCH|DELETE /api/booking-pages/:id`;
 *   `POST /api/booking-pages/:id/reset-link` (body `{}`) → the page with a
 *   new `url`; the old link stops working. Bad input, or a calendar the
 *   User may not use: 400 `invalid_booking_page`.
 * - `GET /api/bookings` → `{ bookings: [{ id, pageId, pageTitle, start, end,
 *   name, email, note, status, eventId }] }`: pending and confirmed ones
 *   not yet ended, soonest first. `POST /api/bookings/:id/approve|decline`
 *   (body `{}`) a pending one (409 `not_pending` otherwise).
 */
export function bookingPageRoutes(deps: { bookingPages: BookingPages }): Hono<AuthEnv> {
  const { bookingPages } = deps;
  const routes = new Hono<AuthEnv>();

  routes.get("/booking-pages", async (c) => c.json({ bookingPages: await bookingPages.list(c.get("user")) }));

  routes.post("/booking-pages", async (c) => {
    const parsed = parseBookingPage(await jsonBody(c), false);
    if (!parsed.ok) return c.json(INVALID, 400);
    const user = c.get("user");
    const input: BookingPageInput = {
      description: "",
      timeZone: user.timeZone,
      bufferBefore: 0,
      bufferAfter: 0,
      minimumNotice: 0,
      calendarIds: null,
      calendarId: null,
      requiresApproval: false,
      enabled: true,
      ...(parsed.value as Pick<BookingPageInput, "title" | "durations" | "windows" | "horizonDays">),
    };
    const page = await bookingPages.create(user, input);
    if (page === "invalid") return c.json(INVALID, 400);
    return c.json(page, 201);
  });

  routes.get("/booking-pages/:id", async (c) => {
    const page = await bookingPages.get(c.get("user"), c.req.param("id"));
    return page ? c.json(page) : c.json(NOT_FOUND, 404);
  });

  routes.patch("/booking-pages/:id", async (c) => {
    const parsed = parseBookingPage(await jsonBody(c), true);
    if (!parsed.ok) return c.json(INVALID, 400);
    const page = await bookingPages.update(c.get("user"), c.req.param("id"), parsed.value);
    if (page === "not-found") return c.json(NOT_FOUND, 404);
    if (page === "invalid") return c.json(INVALID, 400);
    return c.json(page);
  });

  routes.delete("/booking-pages/:id", async (c) => {
    if (!(await bookingPages.remove(c.get("user"), c.req.param("id")))) return c.json(NOT_FOUND, 404);
    return c.body(null, 204);
  });

  routes.post("/booking-pages/:id/reset-link", async (c) => {
    if (!isObject(await jsonBody(c))) return c.json({ error: "invalid_request" }, 400);
    const page = await bookingPages.resetLink(c.get("user"), c.req.param("id"));
    return page ? c.json(page) : c.json(NOT_FOUND, 404);
  });

  routes.get("/bookings", async (c) => c.json({ bookings: await bookingPages.bookings(c.get("user")) }));

  for (const action of ["approve", "decline"] as const) {
    routes.post(`/bookings/:id/${action}`, async (c) => {
      if (!isObject(await jsonBody(c))) return c.json({ error: "invalid_request" }, 400);
      const result = await bookingPages[action](c.get("user"), c.req.param("id"));
      if (result === "not-found") return c.json(NOT_FOUND, 404);
      if (result === "conflict") return c.json({ error: "not_pending" }, 409);
      return c.json(result);
    });
  }

  return routes;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

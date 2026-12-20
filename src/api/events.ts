import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseEventChanges, parseNewEvent, type Events } from "../events.ts";
import { canonicalTimeZone, formatDate, parseInstant } from "../time.ts";

/** The longest range one occurrence query may cover (a year view plus padding). */
const MAX_RANGE_MS = 450 * 24 * 60 * 60 * 1000;

const NOT_FOUND = { error: "not_found" } as const;
const INVALID = { error: "invalid_event" } as const;

/**
 * `/api/events` and `/api/occurrences`.
 *
 * Event JSON: `{ id, calendarId, title, allDay, start, end, timeZone,
 * endTimeZone, location, description, showAs, visibility }`. Times are
 * RFC 3339 instants (input needs an explicit offset); with `allDay: true`
 * they are dates `YYYY-MM-DD`, the end exclusive (Dec 24–26 is `start:
 * "2026-12-24", end: "2026-12-27"`), and the event covers those dates in
 * whatever zone it's viewed in. `timeZone` is the IANA zone the event was
 * written in, `endTimeZone` the end's (a flight lands elsewhere); it
 * defaults to `timeZone`, and setting `timeZone` alone sets both.
 * Switching `allDay` needs both new times. `showAs` `busy|free`,
 * `visibility` `default|public|private`. Occurrences leave out
 * `description` and name their event as `eventId`.
 */
export function eventRoutes(deps: { events: Events }): Hono<AuthEnv> {
  const { events } = deps;
  const routes = new Hono<AuthEnv>();

  routes.get("/occurrences", async (c) => {
    const start = parseInstant(c.req.query("start"));
    const end = parseInstant(c.req.query("end"));
    const timeZone = canonicalTimeZone(c.req.query("timeZone"));
    if (!start || !end || !timeZone || end <= start || end.getTime() - start.getTime() > MAX_RANGE_MS) {
      return c.json({ error: "invalid_range" }, 400);
    }
    const found = await events.occurrences(c.get("user"), { start, end, timeZone });
    return c.json({ occurrences: found.map(withTimes) });
  });

  routes.post("/events", async (c) => {
    const parsed = parseNewEvent(await jsonBody(c));
    if (!parsed.ok) return c.json(INVALID, 400);
    const created = await events.create(c.get("user"), parsed.value);
    if (created === "not-found") return c.json(NOT_FOUND, 404);
    return c.json(withTimes(created), 201);
  });

  routes.get("/events/:id", async (c) => {
    const event = await events.get(c.get("user"), c.req.param("id"));
    return event ? c.json(withTimes(event)) : c.json(NOT_FOUND, 404);
  });

  routes.patch("/events/:id", async (c) => {
    const parsed = parseEventChanges(await jsonBody(c));
    if (!parsed.ok) return c.json(INVALID, 400);
    const updated = await events.update(c.get("user"), c.req.param("id"), parsed.value);
    if (updated === "not-found") return c.json(NOT_FOUND, 404);
    if (updated === "invalid") return c.json(INVALID, 400);
    return c.json(withTimes(updated));
  });

  routes.delete("/events/:id", async (c) => {
    const removed = await events.remove(c.get("user"), c.req.param("id"));
    return removed ? c.body(null, 204) : c.json(NOT_FOUND, 404);
  });

  return routes;
}

/** An event or occurrence as JSON: an all-day one's times are `YYYY-MM-DD`. */
function withTimes<T extends { allDay: boolean; start: Date; end: Date }>(item: T) {
  if (!item.allDay) return item;
  return { ...item, start: formatDate(item.start), end: formatDate(item.end) };
}

/**
 * The request's JSON body, or undefined. Only `application/json` is read,
 * which a cross-site form can't send without a CORS preflight.
 */
export async function jsonBody(c: Context): Promise<unknown> {
  if (!c.req.header("content-type")?.toLowerCase().startsWith("application/json")) return undefined;
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

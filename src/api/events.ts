import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseEventChanges, parseNewEvent, type Events } from "../events.ts";
import { canonicalTimeZone, parseInstant } from "../time.ts";

/** The longest range one occurrence query may cover (a year view plus padding). */
const MAX_RANGE_MS = 450 * 24 * 60 * 60 * 1000;

const NOT_FOUND = { error: "not_found" } as const;
const INVALID = { error: "invalid_event" } as const;

/**
 * `/api/events` and `/api/occurrences`.
 *
 * Event JSON: `{ id, calendarId, title, start, end, timeZone, location,
 * description, showAs, visibility }`, times as RFC 3339 instants (input
 * needs an explicit offset), `showAs` `busy|free`, `visibility`
 * `default|public|private`. Occurrences leave out `description` and name
 * their event as `eventId`.
 *
 * `PATCH /api/events/:id` with a `calendarId` moves the event to that
 * calendar (404 unless the User can edit it). `POST
 * /api/events/:id/duplicate` (no body) copies the event into the same
 * calendar and answers the copy (201); it takes an empty JSON object `{}`.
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
    return c.json({ occurrences: await events.occurrences(c.get("user"), { start, end, timeZone }) });
  });

  routes.post("/events", async (c) => {
    const parsed = parseNewEvent(await jsonBody(c));
    if (!parsed.ok) return c.json(INVALID, 400);
    const created = await events.create(c.get("user"), parsed.value);
    if (created === "not-found") return c.json(NOT_FOUND, 404);
    return c.json(created, 201);
  });

  routes.get("/events/:id", async (c) => {
    const event = await events.get(c.get("user"), c.req.param("id"));
    return event ? c.json(event) : c.json(NOT_FOUND, 404);
  });

  routes.patch("/events/:id", async (c) => {
    const parsed = parseEventChanges(await jsonBody(c));
    if (!parsed.ok) return c.json(INVALID, 400);
    const updated = await events.update(c.get("user"), c.req.param("id"), parsed.value);
    if (updated === "not-found") return c.json(NOT_FOUND, 404);
    if (updated === "invalid") return c.json(INVALID, 400);
    return c.json(updated);
  });

  routes.post("/events/:id/duplicate", async (c) => {
    if (!isObject(await jsonBody(c))) return c.json({ error: "invalid_request" }, 400);
    const copy = await events.duplicate(c.get("user"), c.req.param("id"));
    return copy === "not-found" ? c.json(NOT_FOUND, 404) : c.json(copy, 201);
  });

  routes.delete("/events/:id", async (c) => {
    const removed = await events.remove(c.get("user"), c.req.param("id"));
    return removed ? c.body(null, 204) : c.json(NOT_FOUND, 404);
  });

  return routes;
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

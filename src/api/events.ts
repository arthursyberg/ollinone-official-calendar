import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseEventChanges, parseNewEvent, type Events } from "../events.ts";
import { canonicalTimeZone, formatDate, parseInstant } from "../time.ts";

/** The longest range one occurrence query may cover (a year view plus padding). */
const MAX_RANGE_MS = 450 * 24 * 60 * 60 * 1000;

const NOT_FOUND = { error: "not_found" } as const;
const INVALID = { error: "invalid_event" } as const;
const FORBIDDEN = { error: "forbidden" } as const;

/**
 * `/api/events` and `/api/occurrences`.
 *
 * Event JSON: `{ id, calendarId, title, allDay, start, end, timeZone,
 * endTimeZone, location, description, showAs, visibility, createdBy }`. Times are
 * RFC 3339 instants (input needs an explicit offset); with `allDay: true`
 * they are dates `YYYY-MM-DD`, the end exclusive (Dec 24–26 is `start:
 * "2026-12-24", end: "2026-12-27"`), and the event covers those dates in
 * whatever zone it's viewed in. `timeZone` is the IANA zone the event was
 * written in, `endTimeZone` the end's (a flight lands elsewhere); it
 * defaults to `timeZone`, and setting `timeZone` alone sets both.
 * Switching `allDay` needs both new times. `showAs` `busy|free`,
 * `visibility` `default|public|private`, `createdBy` `{ sub, username }`
 * or null for "deleted user" (output only). Occurrences leave out
 * `description` and `createdBy` and name their event as `eventId`. Sharing: an event the User may only see as busy
 * (free/busy role; a viewer and a private event) comes as a busy block,
 * `busyOnly: true` with blank `eventId`, `title` and `location` (and none
 * for events marked free), and is 404 at `/events/:id`. Creating,
 * changing or deleting events needs the owner or editor role: viewers get
 * 403 `forbidden`.
 *
 * `PATCH /api/events/:id` with a `calendarId` moves the event to that
 * calendar (404 if the User can't see it, 403 if they may only read it).
 * `POST /api/events/:id/duplicate` (body `{}`) copies the event into the
 * same calendar and answers the copy (201).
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
    if (created === "forbidden") return c.json(FORBIDDEN, 403);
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
    if (updated === "forbidden") return c.json(FORBIDDEN, 403);
    if (updated === "invalid") return c.json(INVALID, 400);
    return c.json(withTimes(updated));
  });

  routes.post("/events/:id/duplicate", async (c) => {
    if (!isObject(await jsonBody(c))) return c.json({ error: "invalid_request" }, 400);
    const copy = await events.duplicate(c.get("user"), c.req.param("id"));
    if (copy === "not-found") return c.json(NOT_FOUND, 404);
    if (copy === "forbidden") return c.json(FORBIDDEN, 403);
    return c.json(copy, 201);
  });

  routes.delete("/events/:id", async (c) => {
    const removed = await events.remove(c.get("user"), c.req.param("id"));
    if (removed === "not-found") return c.json(NOT_FOUND, 404);
    if (removed === "forbidden") return c.json(FORBIDDEN, 403);
    return c.body(null, 204);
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

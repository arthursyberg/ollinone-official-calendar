import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseEventChanges, parseNewEvent, SCOPES, type Events, type OccurrenceTarget } from "../events.ts";
import type { Guest } from "../guests.ts";
import { canonicalTimeZone, formatDate, parseDate, parseInstant } from "../time.ts";
import { guestJson } from "./invitations.ts";
import { NOT_FOUND, isObject, isRefusal, jsonBody, refuse } from "./http.ts";

/** The longest range one occurrence query may cover (a year view plus padding). */
const MAX_RANGE_MS = 450 * 24 * 60 * 60 * 1000;

const INVALID = { error: "invalid_event" } as const;
const INVALID_SCOPE = { error: "invalid_scope" } as const;

/**
 * `/api/events` and `/api/occurrences`.
 *
 * Event JSON: `{ id, calendarId, title, allDay, start, end, timeZone,
 * endTimeZone, location, description, showAs, visibility, rrule,
 * createdBy }`. Times are RFC 3339 instants (input needs an explicit
 * offset); with `allDay: true` they are dates `YYYY-MM-DD`, the end
 * exclusive (Dec 24–26 is `start: "2026-12-24", end: "2026-12-27"`), and
 * the event covers those dates in whatever zone it's viewed in.
 * `timeZone` is the IANA zone the event was written in, `endTimeZone` the
 * end's (a flight lands elsewhere); it defaults to `timeZone`, and setting
 * `timeZone` alone sets both. Switching `allDay` needs both new times.
 * `showAs` `busy|free`, `visibility` `default|public|private`,
 * `createdBy` `{ sub, username }` or null for "deleted user" (output only).
 *
 * Repeating events: `rrule` is an iCalendar RRULE such as
 * `FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10` (null for a one-off; what's supported
 * is listed in `src/recurrence.ts`, anything else is 400
 * `invalid_event`), repeated from `start` on `timeZone`'s wall clock, so
 * local times hold across daylight-saving changes. Each occurrence of a
 * repeating event carries `originalStart`, the RFC 3339 instant its rule
 * gave it (00:00Z of the date for all-day ones), which names it:
 * `GET /events/:id?occurrence=<originalStart>` reads that occurrence (the
 * event as it is then, with `originalStart`), and `PATCH` or `DELETE
 * /events/:id?occurrence=…&scope=this|following|all` changes or deletes
 * that occurrence alone, it and every later one (the series splits in two
 * there and `PATCH` returns the new series) or the whole series (times
 * given as that occurrence's: moving it moves every one). A missing or
 * unknown scope is 400 `invalid_scope`, an occurrence the series doesn't
 * have (or cancelled) 404. Without `occurrence`, `PATCH` and `DELETE` act
 * on the whole series as stored (times as its first occurrence's).
 * `rrule` and `calendarId` can't be changed for one occurrence. The whole
 * series (`GET` without `occurrence`) also carries `exceptions`, `[{
 * originalStart, cancelled, changes }]` (`changes`: only the fields that
 * differ for that occurrence); sending them back in `POST /events` or a
 * `PATCH` without `occurrence` puts the series back exactly as it was
 * (undo).
 *
 * `PATCH /api/events/:id` with a `calendarId` moves the event (the whole
 * series) to that calendar (404 if the User can't see it, 403 if they may
 * only read it). `POST /api/events/:id/duplicate` (body `{}`) copies the
 * event (a repeating one with its rule and exceptions) into the same
 * calendar and answers the copy (201).
 *
 * Occurrences leave out `description` and `createdBy` and name their
 * event as `eventId`. Sharing: an event the User may only see as busy
 * (free/busy role; a viewer and a private event) comes as a busy block,
 * `busyOnly: true` with blank `eventId`, `title` and `location` and no
 * `originalStart` (and none for events marked free), and is 404 at
 * `/events/:id`. Creating, changing or deleting events needs the owner or
 * editor role: viewers get 403 `forbidden`.
 *
 * Invitations (`organizer`, `guestPermissions`, `guests`, `invitation`;
 * `POST /events` also takes `guests`, usernames or `{ username }`, 404
 * `unknown_user` for one Calendar has never seen) are documented in
 * `src/api/invitations.ts`.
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
    if (isRefusal(created)) return refuse(c, created);
    if (created === "unknown-user") return c.json({ error: "unknown_user" }, 404);
    return c.json(withTimes(created), 201);
  });

  routes.get("/events/:id", async (c) => {
    const occurrence = c.req.query("occurrence");
    const at = occurrence === undefined ? undefined : parseTime(occurrence);
    if (at === null) return c.json(NOT_FOUND, 404);
    const event = await events.get(c.get("user"), c.req.param("id"), at);
    return event ? c.json(withTimes(event)) : c.json(NOT_FOUND, 404);
  });

  routes.patch("/events/:id", async (c) => {
    const target = targetOf(c);
    if (target === "invalid") return c.json(INVALID_SCOPE, 400);
    if (target === "not-found") return c.json(NOT_FOUND, 404);
    const parsed = parseEventChanges(await jsonBody(c));
    if (!parsed.ok) return c.json(INVALID, 400);
    const updated = await events.update(c.get("user"), c.req.param("id"), parsed.value, target);
    if (isRefusal(updated)) return refuse(c, updated);
    if (updated === "invalid") return c.json(INVALID, 400);
    return c.json(withTimes(updated));
  });

  routes.post("/events/:id/duplicate", async (c) => {
    if (!isObject(await jsonBody(c))) return c.json({ error: "invalid_request" }, 400);
    const copy = await events.duplicate(c.get("user"), c.req.param("id"));
    if (isRefusal(copy)) return refuse(c, copy);
    if (copy === "unknown-user") return c.json(NOT_FOUND, 404);
    return c.json(withTimes(copy), 201);
  });

  routes.delete("/events/:id", async (c) => {
    const target = targetOf(c);
    if (target === "invalid") return c.json(INVALID_SCOPE, 400);
    if (target === "not-found") return c.json(NOT_FOUND, 404);
    const removed = await events.remove(c.get("user"), c.req.param("id"), target);
    if (isRefusal(removed)) return refuse(c, removed);
    return c.body(null, 204);
  });

  return routes;
}

/** An occurrence's original start as a client sends it back: an instant (or a date, for all-day ones). */
function parseTime(value: string): Date | null {
  return parseInstant(value) ?? parseDate(value);
}

/** The `occurrence` and `scope` of an edit or delete, if any. */
function targetOf(c: Context): OccurrenceTarget | undefined | "invalid" | "not-found" {
  const occurrence = c.req.query("occurrence");
  const scope = c.req.query("scope");
  if (occurrence === undefined) return scope === undefined ? undefined : "invalid";
  if (!SCOPES.includes(scope as never)) return "invalid";
  const at = parseTime(occurrence);
  return at ? { occurrence: at, scope: scope as OccurrenceTarget["scope"] } : "not-found";
}

/** An event or occurrence as JSON: an all-day one's times are `YYYY-MM-DD`. */
export function withTimes<T extends { allDay: boolean; start: Date; end: Date; guests?: Guest[] }>(item: T) {
  if (!item.allDay) return item;
  return {
    ...item,
    start: formatDate(item.start),
    end: formatDate(item.end),
    ...(item.guests ? { guests: item.guests.map((g) => guestJson(g, true)) } : {}),
  };
}


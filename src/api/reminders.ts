import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseReminderList, type Reminders } from "../reminders.ts";
import { jsonBody } from "./events.ts";

const NOT_FOUND = { error: "not_found" } as const;
const INVALID = { error: "invalid_reminders" } as const;

/**
 * The User's own reminders (see `src/reminders.ts`), in minutes before the
 * start: whole numbers 0 to 40320 (four weeks), at most 5, answered
 * smallest first without duplicates; anything else is 400
 * `invalid_reminders`.
 *
 * `GET /api/events/:id/reminders` → `{ reminders, useDefault }`
 * (`useDefault`: none set on the event, so these are the calendar's
 * defaults). `PUT` with `{ reminders: [10, 1440] }` sets them for this
 * event (the whole series), `[]` for none, `null` back to the defaults.
 * 404 for an event the User can't read (or sees only as busy).
 *
 * `GET /api/calendars/:id/reminders` → `{ reminders }`, the User's
 * defaults for new and existing events in that calendar; `PUT` with `{
 * reminders: [...] }` sets them (403 `forbidden` for a free/busy member).
 */
export function reminderRoutes(deps: { reminders: Reminders }): Hono<AuthEnv> {
  const { reminders } = deps;
  const routes = new Hono<AuthEnv>();

  routes.get("/events/:id/reminders", async (c) => {
    const found = await reminders.forEvent(c.get("user"), c.req.param("id"));
    return found ? c.json(found) : c.json(NOT_FOUND, 404);
  });

  routes.put("/events/:id/reminders", async (c) => {
    const body = await jsonBody(c);
    const value = (body as { reminders?: unknown } | undefined)?.reminders;
    const minutes = value === null ? null : parseReminderList(value);
    if (minutes === undefined) return c.json(INVALID, 400);
    const found = await reminders.setForEvent(c.get("user"), c.req.param("id"), minutes);
    return found ? c.json(found) : c.json(NOT_FOUND, 404);
  });

  routes.get("/calendars/:id/reminders", async (c) => {
    const found = await reminders.forCalendar(c.get("user"), c.req.param("id"));
    return found ? c.json({ reminders: found }) : c.json(NOT_FOUND, 404);
  });

  routes.put("/calendars/:id/reminders", async (c) => {
    const body = await jsonBody(c);
    const minutes = parseReminderList((body as { reminders?: unknown } | undefined)?.reminders);
    if (minutes === undefined) return c.json(INVALID, 400);
    const found = await reminders.setForCalendar(c.get("user"), c.req.param("id"), minutes);
    if (found === "forbidden") return c.json({ error: "forbidden" }, 403);
    return found ? c.json({ reminders: found }) : c.json(NOT_FOUND, 404);
  });

  return routes;
}

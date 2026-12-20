import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseCalendarChanges, parseNewCalendar, type Calendars } from "../calendars.ts";
import { jsonBody } from "./events.ts";

const INVALID = { error: "invalid_calendar" } as const;
const NOT_FOUND = { error: "not_found" } as const;
const FORBIDDEN = { error: "forbidden" } as const;

/**
 * `/api/calendars`: the calendars the signed-in User can see, their own
 * and those shared with them (sharing itself: `src/api/shares.ts`).
 *
 * Calendar JSON: `{ id, name, color, description, isDefault, hidden, role,
 * owner: { sub, username } | null }`, `color` as `#rrggbb`, `role`
 * `owner|editor|viewer|freebusy`; `owner` is null ("deleted user") for a
 * calendar whose owner was erased with no editor to pass it to, which
 * nobody can manage or edit. `GET /` lists them in the User's order.
 * `POST /` takes `{ name, color?, description? }` and answers 201 (the new
 * calendar goes last). `PATCH /:id` takes any of `{ name, color,
 * description, hidden, isDefault: true }`: `hidden` is the User's own
 * preference, and so is `color` on a calendar shared with them; the rest
 * are owner-only (403 `forbidden` for others). `PUT /order` takes `{ ids }`, every
 * one of the User's calendars once (else 400 `invalid_order`), and answers
 * 204. `DELETE /:id` deletes the calendar and its events (204, owner
 * only); the default answers 409 `default_calendar` until another is made
 * the default.
 */
export function calendarRoutes(deps: { calendars: Calendars }): Hono<AuthEnv> {
  const { calendars } = deps;
  const routes = new Hono<AuthEnv>();

  routes.get("/", async (c) => c.json({ calendars: await calendars.list(c.get("user")) }));

  routes.post("/", async (c) => {
    const parsed = parseNewCalendar(await jsonBody(c));
    if (!parsed.ok) return c.json(INVALID, 400);
    return c.json(await calendars.create(c.get("user"), parsed.value), 201);
  });

  routes.put("/order", async (c) => {
    const body = (await jsonBody(c)) as { ids?: unknown } | undefined;
    const ids = body?.ids;
    const valid = Array.isArray(ids) && ids.every((id) => typeof id === "string");
    if (!valid || !(await calendars.reorder(c.get("user"), ids))) return c.json({ error: "invalid_order" }, 400);
    return c.body(null, 204);
  });

  routes.patch("/:id", async (c) => {
    const parsed = parseCalendarChanges(await jsonBody(c));
    if (!parsed.ok) return c.json(INVALID, 400);
    const updated = await calendars.update(c.get("user"), c.req.param("id"), parsed.value);
    if (updated === "not-found") return c.json(NOT_FOUND, 404);
    if (updated === "forbidden") return c.json(FORBIDDEN, 403);
    return c.json(updated);
  });

  routes.delete("/:id", async (c) => {
    const result = await calendars.remove(c.get("user"), c.req.param("id"));
    if (result === "not-found") return c.json(NOT_FOUND, 404);
    if (result === "forbidden") return c.json(FORBIDDEN, 403);
    if (result === "default") return c.json({ error: "default_calendar" }, 409);
    return c.body(null, 204);
  });

  return routes;
}

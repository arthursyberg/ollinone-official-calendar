import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseNewCalendar, type Calendars } from "../calendars.ts";
import { jsonBody } from "./events.ts";

const INVALID = { error: "invalid_calendar" } as const;

/**
 * `/api/calendars`: the signed-in User's calendars.
 *
 * Calendar JSON: `{ id, name, color, description, isDefault, hidden, role }`,
 * `color` as `#rrggbb`. `GET /` lists them in the User's order.
 * `POST /` takes `{ name, color?, description? }` and answers 201.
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

  return routes;
}

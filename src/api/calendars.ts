import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import type { Calendars } from "../calendars.ts";

/** `/api/calendars`: the signed-in User's calendars. */
export function calendarRoutes(deps: { calendars: Calendars }): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();

  routes.get("/", async (c) => c.json({ calendars: await deps.calendars.list(c.get("user")) }));

  return routes;
}

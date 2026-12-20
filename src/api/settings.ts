import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseSettingsChanges, type Settings } from "../settings.ts";
import { jsonBody } from "./events.ts";

/**
 * `/api/settings`: the signed-in User's view settings.
 *
 * Settings JSON: `{ weekStart, showWeekends, workingHours: { start, end,
 * days }, secondTimeZone, customDays }`. `weekStart` and `days` are 0–6
 * (0 is Sunday); `start` and `end` are `HH:MM` (`end` after `start`, up to
 * `24:00`); `secondTimeZone` is an IANA zone or null; `customDays` is
 * 2–14. `GET /` answers them (defaults until changed); `PATCH /` takes any
 * of the fields (`workingHours` whole) and answers the result, or 400
 * `invalid_settings` changing nothing.
 */
export function settingsRoutes(deps: { settings: Settings }): Hono<AuthEnv> {
  const { settings } = deps;
  const routes = new Hono<AuthEnv>();

  routes.get("/", async (c) => c.json(await settings.get(c.get("user"))));

  routes.patch("/", async (c) => {
    const parsed = parseSettingsChanges(await jsonBody(c));
    if (!parsed.ok) return c.json({ error: "invalid_settings" }, 400);
    return c.json(await settings.update(c.get("user"), parsed.value));
  });

  return routes;
}

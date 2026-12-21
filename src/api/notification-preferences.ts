import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parsePreferences, preferencesOf, updatePreferences } from "../notification-preferences.ts";
import { jsonBody } from "./events.ts";

/**
 * `/api/notification-preferences`: which kinds of notification the
 * signed-in User gets. JSON `{ reminders, invitations, changes, answers }`,
 * all booleans, all true until changed (see `src/notification-preferences.ts`).
 * `GET /` answers them; `PATCH /` takes any of them and answers the
 * result, or 400 `invalid_preferences` changing nothing.
 */
export function notificationPreferenceRoutes(deps: { db: NodePgDatabase }): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();

  routes.get("/", async (c) => c.json(await preferencesOf(deps.db, c.get("user").sub)));

  routes.patch("/", async (c) => {
    const changes = parsePreferences(await jsonBody(c));
    if (!changes) return c.json({ error: "invalid_preferences" }, 400);
    return c.json(await updatePreferences(deps.db, c.get("user").sub, changes));
  });

  return routes;
}

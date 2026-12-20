import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { users } from "../db/schema.ts";
import { canonicalTimeZone } from "../time.ts";
import { jsonBody } from "./events.ts";

/**
 * `GET /api/me` → `{ sub, username, timeZone }`, the signed-in User.
 * `PATCH /api/me` with `{ timeZone }` (an IANA zone) sets the zone they see
 * everything in; 400 `invalid_time_zone` for anything else.
 */
export function meRoutes(deps: { db: NodePgDatabase }): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();

  routes.get("/", (c) => {
    const { sub, username, timeZone } = c.get("user");
    return c.json({ sub, username, timeZone });
  });

  routes.patch("/", async (c) => {
    const body = await jsonBody(c);
    const timeZone = canonicalTimeZone((body as { timeZone?: unknown } | undefined)?.timeZone);
    if (!timeZone) return c.json({ error: "invalid_time_zone" }, 400);
    const { sub, username } = c.get("user");
    await deps.db.update(users).set({ timeZone }).where(eq(users.sub, sub));
    return c.json({ sub, username, timeZone });
  });

  return routes;
}

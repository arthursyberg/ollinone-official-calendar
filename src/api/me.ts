import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import type { Calendars } from "../calendars.ts";
import type { Clock } from "../clock.ts";
import { users } from "../db/schema.ts";
import type { Events } from "../events.ts";
import { localeFrom } from "../i18n.ts";
import type { Settings } from "../settings.ts";
import type { Tasks } from "../tasks.ts";
import { canonicalTimeZone } from "../time.ts";
import { withTimes } from "./events.ts";
import { jsonBody } from "./http.ts";

/**
 * `GET /api/me` → `{ sub, username, timeZone }`, the signed-in User.
 * `GET /api/me/export` → `{ exportedAt, user, settings, calendars, events, tasks }`,
 * the signed-in User's personal export.
 * `PATCH /api/me` with `{ timeZone }` (an IANA zone) sets the zone they see
 * everything in; 400 `invalid_time_zone` for anything else.
 */
export function meRoutes(deps: {
  db: NodePgDatabase;
  clock: Clock;
  calendars: Calendars;
  events: Events;
  tasks: Tasks;
  settings: Settings;
}): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();

  routes.get("/", (c) => {
    const { sub, username, timeZone } = c.get("user");
    return c.json({ sub, username, timeZone });
  });

  routes.get("/export", async (c) => {
    const user = c.get("user");
    const locale = localeFrom(c.req.header("accept-language"));
    const settings = await deps.settings.get(user, locale);
    const calendars = await deps.calendars.list(user);
    const events = await deps.events.list(user);
    const tasks = await deps.tasks.list(user);
    return c.json({
      exportedAt: deps.clock.now().toISOString(),
      user: { sub: user.sub, username: user.username, timeZone: user.timeZone },
      settings,
      calendars,
      events: events.map(withTimes),
      tasks,
    });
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

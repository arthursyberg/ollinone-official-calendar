import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type pg from "pg";
import { calendarRoutes } from "./api/calendars.ts";
import { eventRoutes } from "./api/events.ts";
import { authRoutes, requireSession, type AuthDeps, type AuthEnv } from "./auth.ts";
import { createCalendars } from "./calendars.ts";
import { createEvents } from "./events.ts";
import type { Config } from "./config.ts";
import type { Clock } from "./clock.ts";
import { createHubSignIn } from "./hub-sign-in.ts";
import { noticeRoutes } from "./notices.ts";
import { homePage } from "./pages.ts";
import { createSessions } from "./sessions.ts";

export interface AppDeps {
  clock: Clock;
  log: (message: string) => void;
  db: pg.Pool;
}

/** Calendar's HTTP surface. */
export function createApp(config: Config, deps: AppDeps): Hono<AuthEnv> {
  const db = drizzle({ client: deps.db });
  const hub = createHubSignIn(config, deps.clock);
  const sessions = createSessions(db, deps.clock, hub);
  const calendars = createCalendars(db, deps.clock);
  const events = createEvents(db, deps.clock, calendars);
  const app = new Hono<AuthEnv>();

  // Answers as soon as the server listens: never touches the Hub or the
  // database, and says nothing about versions or errors.
  app.get("/healthz", (c) => c.text("ok"));

  // Must match `notices.endpoint` in apps/calendar/ollinone.yaml.
  app.route(
    "/ollinone/notices",
    noticeRoutes({
      noticeKey: config.noticeKey,
      clientId: config.oidc.clientId,
      log: deps.log,
      handlers: {
        // User Deletion. Erasing an unknown or already-erased User succeeds.
        "user.deleted": (notice) => sessions.eraseUser(notice.subject),
      },
    }),
  );

  const auth: AuthDeps = {
    config,
    clock: deps.clock,
    db,
    hub,
    sessions,
    log: deps.log,
    onSignIn: (user) => calendars.ensureDefault(user),
  };
  app.route("/", authRoutes(auth));

  // Everything below needs a session.
  app.use("*", requireSession(auth));

  app.get("/", (c) => c.html(homePage(c.get("user").username)));
  app.get("/api/me", (c) => {
    const { sub, username } = c.get("user");
    return c.json({ sub, username });
  });
  app.route("/api/calendars", calendarRoutes({ calendars }));
  app.route("/api", eventRoutes({ events }));

  return app;
}

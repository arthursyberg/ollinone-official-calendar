import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type pg from "pg";
import { authRoutes, requireSession, type AuthEnv } from "./auth.ts";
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

  app.route("/", authRoutes({ config, clock: deps.clock, db, hub, sessions, log: deps.log }));

  // Everything below needs a session.
  app.use("*", requireSession({ config, clock: deps.clock, db, hub, sessions, log: deps.log }));

  app.get("/", (c) => c.html(homePage(c.get("user").username)));
  app.get("/api/me", (c) => {
    const { sub, username } = c.get("user");
    return c.json({ sub, username });
  });

  return app;
}

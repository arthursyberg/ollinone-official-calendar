import { Hono } from "hono";
import type pg from "pg";
import type { Config } from "./config.ts";
import type { Clock } from "./clock.ts";
import { noticeRoutes } from "./notices.ts";

export interface AppDeps {
  clock: Clock;
  log: (message: string) => void;
  db: pg.Pool;
}

/** Calendar's HTTP surface. */
export function createApp(config: Config, deps: AppDeps): Hono {
  const app = new Hono();

  // Answers as soon as the server listens: never touches the Hub or the
  // database, and says nothing about versions or errors.
  app.get("/healthz", (c) => c.text("ok"));

  // Must match `notices.endpoint` in apps/calendar/ollinone.yaml.
  app.route("/ollinone/notices", noticeRoutes({ noticeKey: config.noticeKey, clientId: config.oidc.clientId, log: deps.log }));

  return app;
}

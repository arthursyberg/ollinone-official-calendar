import { Hono } from "hono";
import type { Config } from "./config.ts";
import type { Clock } from "./clock.ts";

export interface AppDeps {
  clock: Clock;
  log: (message: string) => void;
}

/** Calendar's HTTP surface. */
export function createApp(_config: Config, _deps: AppDeps): Hono {
  const app = new Hono();

  // Answers as soon as the server listens: never touches the Hub or the
  // database, and says nothing about versions or errors.
  app.get("/healthz", (c) => c.text("ok"));

  return app;
}

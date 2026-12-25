import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import pg from "pg";
import { createApp, type AppDeps } from "./app.ts";
import type { Config } from "./config.ts";
import { migrateWhenReachable } from "./db/migrate.ts";

export type ServerDeps = Omit<AppDeps, "db" | "signal" | "ready"> & {
  /**
   * The address to listen on; every address when unset (the container).
   * Tests pass 127.0.0.1: on macOS a server on every address can share its
   * port number with another bound to 127.0.0.1 alone, which then takes
   * the requests meant for it.
   */
  host?: string;
};

export interface RunningServer {
  url: string;
  /** Resolves once the database is migrated. Never rejects. */
  ready: Promise<void>;
  /** Stops accepting requests, ends open connections and closes the database pool. */
  stop(): Promise<void>;
}

const STOP_GRACE_MS = 3000;

/**
 * Starts listening at once, then migrates the database in the background.
 * Never fails because the Hub or the database is down: the Hub fails an
 * install whose container exits before its first health check.
 */
export async function startServer(config: Config, deps: ServerDeps): Promise<RunningServer> {
  const pool = new pg.Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000 });
  // An idle client losing its connection must not crash the process.
  pool.on("error", (error) => deps.log(`database connection lost: ${error.message}`));

  const stopping = new AbortController();
  // The notification worker waits for the migrations, which start once listening.
  let migrated = () => {};
  const { host, ...appDeps } = deps;
  const app = createApp(config, { ...appDeps, db: pool, signal: stopping.signal, ready: new Promise<void>((resolve) => (migrated = resolve)) });
  const server = createAdaptorServer({ fetch: app.fetch }) as Server;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;

  const ready = migrateWhenReachable(pool, { signal: stopping.signal, log: deps.log });
  void ready.then(() => migrated());

  let stopped: Promise<void> | undefined;
  async function stop() {
    stopping.abort();
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeIdleConnections();
    // Long-lived streams don't get to hold up a stop past the grace period.
    const force = setTimeout(() => server.closeAllConnections(), STOP_GRACE_MS);
    await closed;
    clearTimeout(force);
    await pool.end();
  }

  return {
    url: `http://127.0.0.1:${port}`,
    ready,
    stop: () => (stopped ??= stop()),
  };
}

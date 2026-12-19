import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { createApp, type AppDeps } from "./app.ts";
import type { Config } from "./config.ts";

export type ServerDeps = AppDeps;

export interface RunningServer {
  url: string;
  stop(): Promise<void>;
}

/** Starts listening. Never fails because the Hub or the database is down. */
export async function startServer(config: Config, deps: ServerDeps): Promise<RunningServer> {
  const app = createApp(config, deps);
  const server = createAdaptorServer({ fetch: app.fetch }) as Server;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    async stop() {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      // Open streams don't get to hold up a stop.
      const force = setTimeout(() => server.closeAllConnections(), 2000);
      await closed;
      clearTimeout(force);
    },
  };
}

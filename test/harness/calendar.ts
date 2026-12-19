import { startServer, type RunningServer } from "../../src/server.ts";
import type { Config } from "../../src/config.ts";
import { TestClock } from "./clock.ts";
import { manifest } from "./manifest.ts";
import type { StandInHub } from "./stand-in-hub.ts";

// Nothing listens on port 1, so connections are refused straight away.
const UNREACHABLE = "http://127.0.0.1:1";

export interface StartCalendarOptions {
  hub: StandInHub | "unreachable";
  /** A Postgres connection URL (see `createTestDatabase`) or "unreachable". */
  database: string | "unreachable";
  clock?: TestClock;
  config?: Partial<Config>;
}

export interface RunningCalendar extends RunningServer {
  clock: TestClock;
  config: Config;
}

/**
 * Starts Calendar in this process, on a free port, wired to a stand-in Hub
 * and a test database the way the Hub would wire a real install.
 */
export async function startCalendar(options: StartCalendarOptions): Promise<RunningCalendar> {
  const clock = options.clock ?? new TestClock();
  const hub = options.hub === "unreachable" ? null : options.hub;
  const config: Config = {
    port: 0,
    appUrl: "https://calendar.hub.test",
    databaseUrl:
      options.database === "unreachable"
        ? "postgres://calendar:calendar@127.0.0.1:1/calendar?sslmode=disable"
        : options.database,
    oidc: {
      clientId: manifest.id,
      clientSecret: "test-client-secret",
      issuer: hub?.issuer ?? "https://hub.hub.test/oidc",
      discoveryUrl: hub?.discoveryUrl ?? `${UNREACHABLE}/oidc/.well-known/openid-configuration`,
    },
    noticeKey: hub?.noticeKey ?? Buffer.alloc(32).toString("base64"),
    ...options.config,
  };
  const server = await startServer(config, { clock, log: () => {} });
  return { ...server, clock, config };
}

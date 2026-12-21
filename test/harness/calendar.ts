import { startServer, type RunningServer } from "../../src/server.ts";
import type { Config } from "../../src/config.ts";
import { Browser } from "./browser.ts";
import { TestClock } from "./clock.ts";
import { manifest } from "./manifest.ts";
import { startPushService, type PushService } from "./push-service.ts";
import type { StandInHub } from "./stand-in-hub.ts";

// Nothing listens on port 1, so connections are refused straight away.
const UNREACHABLE = "http://127.0.0.1:1";

export interface StartCalendarOptions {
  hub: StandInHub | "unreachable";
  /** A Postgres connection URL (see `createTestDatabase`) or "unreachable". */
  database: string | "unreachable";
  clock?: TestClock;
  config?: Partial<Config>;
  /** The browsers' push services; a fresh stand-in unless given. */
  push?: PushService;
  /** How long requests wait for the migrations before answering 503; Calendar's default unless set. */
  startingWaitMs?: number;
}

export interface RunningCalendar extends RunningServer {
  clock: TestClock;
  config: Config;
  /** The stand-in push service Calendar sends Web Push to. */
  push: PushService;
  /** A fresh browser that reaches Calendar at its public address, `config.appUrl`. */
  browser(): Browser;
}

/**
 * Starts Calendar in this process, on a free port, wired to a stand-in Hub
 * and a test database the way the Hub would wire a real install (which
 * includes registering it as the Hub's OIDC client).
 */
export async function startCalendar(options: StartCalendarOptions): Promise<RunningCalendar> {
  const hub = options.hub === "unreachable" ? null : options.hub;
  // Calendar and the Hub share one clock, as they share real time.
  const clock = options.clock ?? hub?.clock ?? new TestClock();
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
    defaultTimeZone: "UTC",
    // OLLINONE_SECRET_APP_KEY: 64 hex digits.
    appKey: "5ec7e75ec7e75ec7e75ec7e75ec7e75ec7e75ec7e75ec7e75ec7e75ec7e75ec7",
    ...options.config,
  };
  hub?.registerApp({ clientId: config.oidc.clientId, clientSecret: config.oidc.clientSecret, appUrl: config.appUrl });
  const push = options.push ?? startPushService(clock);
  // Streams check their session often, so a test sees one end quickly; the
  // notification worker looks for due work often, so a test sees it soon
  // after moving the clock.
  const server = await startServer(config, {
    clock,
    log: process.env.CALENDAR_TEST_LOG ? (m: string) => console.log(m) : () => {},
    liveHeartbeatMs: 200,
    workerIntervalMs: 50,
    pushFetch: push.fetch,
    startingWaitMs: options.startingWaitMs,
  });
  return { ...server, clock, config, push, browser: () => new Browser({ [config.appUrl]: server.url }, config.appUrl) };
}

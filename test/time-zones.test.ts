import { afterEach, expect, test } from "vitest";
import type { Config } from "../src/config.ts";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Each User's time zone, the Admin's DEFAULT_TIMEZONE, and events written
// in other zones.

let hub: StandInHub;
let calendar: RunningCalendar;

async function start(config: Partial<Config> = {}, database?: string) {
  hub ??= await startStandInHub();
  calendar = await startCalendar({ hub, database: database ?? (await createTestDatabase()), config });
  await calendar.ready;
}

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
  hub = undefined as never;
});

async function signedIn(username: string): Promise<Browser> {
  hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return browser;
}

function api(browser: Browser, method: string, path: string, body?: unknown) {
  return browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function me(browser: Browser) {
  const res = await api(browser, "GET", "/me");
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as { sub: string; username: string; timeZone: string };
}

test("a new User starts in UTC when the Admin set no default time zone", async () => {
  await start();
  const ana = await signedIn("ana");

  expect((await me(ana)).timeZone).toBe("UTC");
});

test("a new User starts in the Admin's DEFAULT_TIMEZONE", async () => {
  await start({ defaultTimeZone: "America/Chicago" });
  const ana = await signedIn("ana");

  expect((await me(ana)).timeZone).toBe("America/Chicago");
});

test("a User sets their own time zone, and it stays when the Admin's default changes", async () => {
  const database = await createTestDatabase();
  await start({ defaultTimeZone: "America/Chicago" }, database);
  const ana = await signedIn("ana");

  const res = await api(ana, "PATCH", "/me", { timeZone: "Asia/Tokyo" });
  expect(res.status).toBe(200);
  expect(JSON.parse(res.body).timeZone).toBe("Asia/Tokyo");

  await calendar.stop();
  await start({ defaultTimeZone: "Europe/Prague" }, database);
  const again = calendar.browser();
  await signIn(calendar, hub, again, "ana");
  expect((await me(again)).timeZone).toBe("Asia/Tokyo");
});

test("a time zone the runtime doesn't know is refused", async () => {
  await start();
  const ana = await signedIn("ana");

  for (const timeZone of ["Mars/Olympus", "+02:00", "", 7]) {
    const res = await api(ana, "PATCH", "/me", { timeZone });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_time_zone" });
  }
  expect((await me(ana)).timeZone).toBe("UTC");
});

import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

let hub: StandInHub;
let calendar: RunningCalendar;

beforeEach(async () => {
  hub = await startStandInHub();
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
});

async function calendars(browser: Browser) {
  const res = await browser.json("GET", `${calendar.config.appUrl}/api/calendars`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body).calendars as { id: string; name: string; color: string; isDefault: boolean }[];
}

test("a User gets a default calendar the first time they sign in", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();

  await signIn(calendar, hub, browser, "ana");

  const list = await calendars(browser);
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ name: "ana", isDefault: true });
  expect(list[0]!.color).toMatch(/^#[0-9a-f]{6}$/);
});

test("signing in again, or in two browsers at once, keeps the one default calendar", async () => {
  hub.addUser("ana");
  const first = calendar.browser();
  const second = calendar.browser();
  const third = calendar.browser();

  await Promise.all([signIn(calendar, hub, first, "ana"), signIn(calendar, hub, second, "ana")]);
  await signIn(calendar, hub, third, "ana");

  expect(await calendars(third)).toHaveLength(1);
});

test("each User sees only their own calendars", async () => {
  hub.addUser("ana");
  hub.addUser("ben");
  const ana = calendar.browser();
  const ben = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
  await signIn(calendar, hub, ben, "ben");

  expect((await calendars(ana)).map((c) => c.name)).toEqual(["ana"]);
  expect((await calendars(ben)).map((c) => c.name)).toEqual(["ben"]);
});

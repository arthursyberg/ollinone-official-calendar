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

interface CalendarJson {
  id: string;
  name: string;
  color: string;
  description: string;
  isDefault: boolean;
  hidden: boolean;
}

async function calendars(browser: Browser) {
  const res = await browser.json("GET", `${calendar.config.appUrl}/api/calendars`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body).calendars as CalendarJson[];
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

function api(browser: Browser, method: string, path: string, body?: unknown) {
  return browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function signedIn(username: string): Promise<{ sub: string; browser: Browser }> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, browser };
}

async function createCalendar(browser: Browser, body: Record<string, unknown>) {
  const res = await api(browser, "POST", "/calendars", body);
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as CalendarJson;
}

test("a User creates more calendars with a name, a color and a description", async () => {
  const { browser } = await signedIn("ana");

  const work = await createCalendar(browser, { name: "Work", color: "#0b8043", description: "Office hours" });

  expect(work).toMatchObject({ name: "Work", color: "#0b8043", description: "Office hours", isDefault: false, hidden: false, role: "owner" });
  expect((await calendars(browser)).map((c) => c.name)).toEqual(["ana", "Work"]);
  // A name is required; color and description are optional.
  expect((await api(browser, "POST", "/calendars", { name: "  " })).status).toBe(400);
  expect((await api(browser, "POST", "/calendars", { name: "Gym", color: "red" })).status).toBe(400);
  const gym = await createCalendar(browser, { name: "Gym" });
  expect(gym.color).toMatch(/^#[0-9a-f]{6}$/);
  expect(gym.description).toBe("");
});

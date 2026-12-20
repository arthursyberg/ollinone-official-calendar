import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Sharing calendars with other Users, through the JSON API.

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
  role: string;
  owner: { sub: string; username: string };
}

interface Person {
  sub: string;
  browser: Browser;
}

function api(browser: Browser, method: string, path: string, body?: unknown) {
  return browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function signedIn(username: string): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, browser };
}

async function calendars(browser: Browser) {
  const res = await api(browser, "GET", "/calendars");
  expect(res.status).toBe(200);
  return JSON.parse(res.body).calendars as CalendarJson[];
}

async function createCalendar(browser: Browser, body: Record<string, unknown>) {
  const res = await api(browser, "POST", "/calendars", body);
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as CalendarJson;
}

async function share(owner: Browser, calendarId: string, username: string, role: string) {
  const res = await api(owner, "POST", `/calendars/${calendarId}/shares`, { username, role });
  expect(res.status).toBe(200);
  return JSON.parse(res.body);
}

const WEEK = new URLSearchParams({ start: "2026-06-15T00:00:00Z", end: "2026-06-22T00:00:00Z", timeZone: "UTC" });

async function createEvent(browser: Browser, calendarId: string, fields: Record<string, unknown> = {}) {
  const res = await api(browser, "POST", "/events", {
    title: "Review",
    start: "2026-06-16T09:00:00Z",
    end: "2026-06-16T10:00:00Z",
    timeZone: "UTC",
    location: "Room 4",
    calendarId,
    ...fields,
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as { id: string; calendarId: string; title: string };
}

async function occurrences(browser: Browser) {
  const res = await api(browser, "GET", `/occurrences?${WEEK}`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body).occurrences as Record<string, unknown>[];
}

test("a calendar shared with a viewer appears in their sidebar with its owner, events and all", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = await createCalendar(ana.browser, { name: "Work", color: "#0b8043" });
  await createEvent(ana.browser, work.id);

  const shared = await share(ana.browser, work.id, "ben", "viewer");

  expect(shared).toEqual({ sub: ben.sub, username: "ben", role: "viewer" });
  const list = await calendars(ben.browser);
  expect(list.map((c) => c.name)).toEqual(["ben", "Work"]);
  expect(list[1]).toMatchObject({ id: work.id, role: "viewer", isDefault: false, color: "#0b8043", owner: { sub: ana.sub, username: "ana" } });
  expect(list[0]).toMatchObject({ role: "owner", owner: { sub: ben.sub, username: "ben" } });
  expect((await occurrences(ben.browser)).map((o) => [o.title, o.location])).toEqual([["Review", "Room 4"]]);
});

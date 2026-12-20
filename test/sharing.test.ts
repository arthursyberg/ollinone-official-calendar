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

async function createEvent(browser: Browser, calendarId?: string, fields: Record<string, unknown> = {}) {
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

test("an editor manages the calendar's events, but only the owner renames, deletes or shares it", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  await signedIn("cy");
  const work = await createCalendar(ana.browser, { name: "Work" });
  const anas = await createEvent(ana.browser, work.id);
  await share(ana.browser, work.id, "ben", "editor");

  const bens = await createEvent(ben.browser, work.id, { title: "Planning" });
  expect(bens.calendarId).toBe(work.id);
  expect((await api(ben.browser, "PATCH", `/events/${anas.id}`, { title: "Review (moved)" })).status).toBe(200);
  expect((await api(ben.browser, "DELETE", `/events/${bens.id}`)).status).toBe(204);
  expect((await occurrences(ana.browser)).map((o) => o.title)).toEqual(["Review (moved)"]);

  for (const [method, path, body] of [
    ["PATCH", `/calendars/${work.id}`, { name: "Ben's now" }],
    ["PATCH", `/calendars/${work.id}`, { description: "Mine" }],
    ["PATCH", `/calendars/${work.id}`, { isDefault: true }],
    ["DELETE", `/calendars/${work.id}`, undefined],
    ["GET", `/calendars/${work.id}/shares`, undefined],
    ["POST", `/calendars/${work.id}/shares`, { username: "cy", role: "viewer" }],
    ["PUT", `/calendars/${work.id}/shares/${ben.sub}`, { role: "viewer" }],
  ] as const) {
    const res = await api(ben.browser, method, path, body);
    expect([method, path, res.status]).toEqual([method, path, 403]);
    expect(JSON.parse(res.body)).toEqual({ error: "forbidden" });
  }
  expect((await calendars(ana.browser))[1]).toMatchObject({ name: "Work", description: "" });
  // Events without a calendar still land in Ben's own default.
  expect((await createEvent(ben.browser)).calendarId).not.toBe(work.id);
});

test("a viewer reads events but can't create, change or delete them", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = await createCalendar(ana.browser, { name: "Work" });
  const review = await createEvent(ana.browser, work.id, { description: "Agenda" });
  await share(ana.browser, work.id, "ben", "viewer");

  const res = await api(ben.browser, "GET", `/events/${review.id}`);
  expect(res.status).toBe(200);
  expect(JSON.parse(res.body)).toMatchObject({ title: "Review", description: "Agenda" });
  expect((await api(ben.browser, "PATCH", `/events/${review.id}`, { title: "Mine" })).status).toBe(403);
  expect((await api(ben.browser, "DELETE", `/events/${review.id}`)).status).toBe(403);
  const create = await api(ben.browser, "POST", "/events", {
    title: "Sneaky",
    start: "2026-06-16T11:00:00Z",
    end: "2026-06-16T12:00:00Z",
    timeZone: "UTC",
    calendarId: work.id,
  });
  expect(create.status).toBe(403);
  expect(JSON.parse(create.body)).toEqual({ error: "forbidden" });
  expect((await occurrences(ana.browser)).map((o) => o.title)).toEqual(["Review"]);
});

const BUSY_BLOCK = { eventId: "", title: "", location: "", busyOnly: true, showAs: "busy" };

test("free/busy only shows busy blocks, without details and without events marked free", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = await createCalendar(ana.browser, { name: "Work" });
  const review = await createEvent(ana.browser, work.id);
  await createEvent(ana.browser, work.id, { title: "Lunch", showAs: "free", start: "2026-06-17T12:00:00Z", end: "2026-06-17T13:00:00Z" });
  await share(ana.browser, work.id, "ben", "freebusy");

  expect((await calendars(ben.browser))[1]).toMatchObject({ id: work.id, role: "freebusy", name: "Work" });
  const seen = await occurrences(ben.browser);
  expect(seen).toEqual([
    { ...BUSY_BLOCK, calendarId: work.id, start: "2026-06-16T09:00:00.000Z", end: "2026-06-16T10:00:00.000Z", timeZone: "UTC", visibility: "private" },
  ]);
  expect((await api(ben.browser, "GET", `/events/${review.id}`)).status).toBe(404);
  expect((await api(ben.browser, "PATCH", `/events/${review.id}`, { title: "x" })).status).toBe(404);
  expect((await api(ben.browser, "DELETE", `/events/${review.id}`)).status).toBe(404);
});

test("a private event shows only as busy to viewers, in full to editors", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const work = await createCalendar(ana.browser, { name: "Work" });
  const secret = await createEvent(ana.browser, work.id, { title: "Doctor", visibility: "private" });
  await share(ana.browser, work.id, "ben", "viewer");
  await share(ana.browser, work.id, "cy", "editor");

  expect(await occurrences(ben.browser)).toMatchObject([{ ...BUSY_BLOCK, calendarId: work.id }]);
  expect((await api(ben.browser, "GET", `/events/${secret.id}`)).status).toBe(404);
  expect((await occurrences(cy.browser)).map((o) => [o.title, o.location, o.busyOnly])).toEqual([["Doctor", "Room 4", undefined]]);
  expect((await api(cy.browser, "GET", `/events/${secret.id}`)).status).toBe(200);
});

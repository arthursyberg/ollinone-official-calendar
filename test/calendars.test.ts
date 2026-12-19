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

test("a User renames, recolors, describes, hides and shows their calendar", async () => {
  const { browser } = await signedIn("ana");
  const work = await createCalendar(browser, { name: "Work" });

  const res = await api(browser, "PATCH", `/calendars/${work.id}`, { name: "Office", color: "#D50000", description: "9 to 5", hidden: true });

  expect(res.status).toBe(200);
  const expected = { id: work.id, name: "Office", color: "#d50000", description: "9 to 5", hidden: true, isDefault: false };
  expect(JSON.parse(res.body)).toMatchObject(expected);
  expect((await calendars(browser))[1]).toMatchObject(expected);

  await api(browser, "PATCH", `/calendars/${work.id}`, { hidden: false });
  expect((await calendars(browser))[1]).toMatchObject({ name: "Office", hidden: false });

  expect((await api(browser, "PATCH", `/calendars/${work.id}`, { name: "" })).status).toBe(400);
  expect((await api(browser, "PATCH", `/calendars/${work.id}`, { hidden: "yes" })).status).toBe(400);
});

const WEEK = new URLSearchParams({ start: "2026-06-15T00:00:00Z", end: "2026-06-22T00:00:00Z", timeZone: "UTC" });

async function createEvent(browser: Browser, title: string, calendarId?: string) {
  const res = await api(browser, "POST", "/events", {
    title,
    start: "2026-06-16T09:00:00Z",
    end: "2026-06-16T10:00:00Z",
    timeZone: "UTC",
    ...(calendarId ? { calendarId } : {}),
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as { id: string; calendarId: string };
}

async function titles(browser: Browser) {
  const res = await api(browser, "GET", `/occurrences?${WEEK}`);
  return (JSON.parse(res.body).occurrences as { title: string }[]).map((o) => o.title).sort();
}

test("deleting a calendar deletes its events", async () => {
  const { browser } = await signedIn("ana");
  const work = await createCalendar(browser, { name: "Work" });
  const review = await createEvent(browser, "Review", work.id);
  await createEvent(browser, "Dentist");

  const res = await api(browser, "DELETE", `/calendars/${work.id}`);

  expect(res.status).toBe(204);
  expect((await calendars(browser)).map((c) => c.name)).toEqual(["ana"]);
  expect(await titles(browser)).toEqual(["Dentist"]);
  expect((await api(browser, "GET", `/events/${review.id}`)).status).toBe(404);
  expect((await api(browser, "DELETE", `/calendars/${work.id}`)).status).toBe(404);
});

test("the default calendar can't be deleted until another is the default", async () => {
  const { browser } = await signedIn("ana");
  const [main] = await calendars(browser);

  const res = await api(browser, "DELETE", `/calendars/${main!.id}`);

  expect(res.status).toBe(409);
  expect(JSON.parse(res.body)).toEqual({ error: "default_calendar" });
  expect(await calendars(browser)).toHaveLength(1);
});

test("a User sets another calendar as the default, and new events land there", async () => {
  const { browser } = await signedIn("ana");
  const [main] = await calendars(browser);
  const work = await createCalendar(browser, { name: "Work" });

  const res = await api(browser, "PATCH", `/calendars/${work.id}`, { isDefault: true });

  expect(res.status).toBe(200);
  expect(JSON.parse(res.body)).toMatchObject({ id: work.id, isDefault: true });
  expect((await calendars(browser)).map((c) => [c.name, c.isDefault])).toEqual([
    ["ana", false],
    ["Work", true],
  ]);
  expect((await createEvent(browser, "Review")).calendarId).toBe(work.id);
  // Now the old default can go; there's no "not default" to set, only another default.
  expect((await api(browser, "PATCH", `/calendars/${work.id}`, { isDefault: false })).status).toBe(400);
  expect((await api(browser, "DELETE", `/calendars/${main!.id}`)).status).toBe(204);
});

test("making calendars the default at the same time leaves exactly one default", async () => {
  const { browser } = await signedIn("ana");
  const made = await Promise.all(["A", "B", "C", "D"].map((name) => createCalendar(browser, { name })));

  const results = await Promise.all(made.map((c) => api(browser, "PATCH", `/calendars/${c.id}`, { isDefault: true })));

  expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
  expect((await calendars(browser)).filter((c) => c.isDefault)).toHaveLength(1);
});

test("a User can't see or change someone else's calendar", async () => {
  const { browser: ana } = await signedIn("ana");
  const { browser: ben } = await signedIn("ben");
  const work = await createCalendar(ana, { name: "Work" });

  for (const [method, path, body] of [
    ["PATCH", `/calendars/${work.id}`, { name: "Mine" }],
    ["DELETE", `/calendars/${work.id}`, undefined],
    ["PATCH", "/calendars/not-a-uuid", { name: "Mine" }],
  ] as const) {
    const res = await api(ben, method, path, body);
    expect(res.status).toBe(404);
    expect(JSON.parse(res.body)).toEqual({ error: "not_found" });
  }
  expect((await calendars(ana))[1]).toMatchObject({ name: "Work" });
});

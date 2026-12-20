import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Searching events through the API: by title, location and description,
// across every calendar the User can see, within the sharing rules; a
// repeating event is found at its next occurrence. The clock starts at
// 2026-06-15T09:00Z.

let hub: StandInHub;
let calendar: RunningCalendar;
let ana: Browser;

beforeEach(async () => {
  hub = await startStandInHub();
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
  ana = await signedIn("ana");
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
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

type Json = Record<string, unknown> & { id: string };

async function create(browser: Browser, event: Record<string, unknown>): Promise<Json> {
  const res = await api(browser, "POST", "/events", { timeZone: "UTC", ...event });
  expect(res.status, res.body).toBe(201);
  return JSON.parse(res.body);
}

type Result = Record<string, unknown> & { eventId: string; title: string; start: string };

async function search(browser: Browser, q: string): Promise<Result[]> {
  const res = await api(browser, "GET", `/search?${new URLSearchParams({ q })}`);
  expect(res.status, res.body).toBe(200);
  return JSON.parse(res.body).results;
}

const titles = (results: Result[]) => results.map((r) => r.title);

test("finds events by title, location or description, ignoring case", async () => {
  const lunch = await create(ana, { title: "Lunch with Bo", start: "2026-06-16T12:00:00Z", end: "2026-06-16T13:00:00Z" });
  await create(ana, { title: "Review", location: "Luigi's", start: "2026-06-17T12:00:00Z", end: "2026-06-17T13:00:00Z" });
  await create(ana, { title: "Planning", description: "Bring the LUNCH menu", start: "2026-06-18T12:00:00Z", end: "2026-06-18T13:00:00Z" });
  await create(ana, { title: "Dentist", start: "2026-06-19T12:00:00Z", end: "2026-06-19T13:00:00Z" });

  expect(await search(ana, "lunch")).toMatchObject([
    { eventId: lunch.id, title: "Lunch with Bo", start: "2026-06-16T12:00:00.000Z", end: "2026-06-16T13:00:00.000Z" },
    { title: "Planning" },
  ]);
  expect(titles(await search(ana, "LUIGI"))).toEqual(["Review"]);
  expect(await search(ana, "nothing like this")).toEqual([]);
});

test("every word must appear, each in any field; % and _ are plain characters", async () => {
  await create(ana, { title: "Lunch", location: "Luigi's", start: "2026-06-16T12:00:00Z", end: "2026-06-16T13:00:00Z" });
  await create(ana, { title: "Lunch", location: "Canteen", start: "2026-06-17T12:00:00Z", end: "2026-06-17T13:00:00Z" });
  await create(ana, { title: "Raise 5% for team_a", start: "2026-06-18T12:00:00Z", end: "2026-06-18T13:00:00Z" });

  expect(await search(ana, "luigi lunch")).toMatchObject([{ location: "Luigi's" }]);
  expect(titles(await search(ana, "5%"))).toEqual(["Raise 5% for team_a"]);
  expect(await search(ana, "%")).toHaveLength(1);
  expect(await search(ana, "m_a")).toHaveLength(1);
  expect(await search(ana, "_")).toHaveLength(1);
});

test("upcoming events come first, soonest first, then past ones, latest first", async () => {
  // Now is 2026-06-15T09:00Z.
  for (const [title, start] of [
    ["Sync last year", "2025-06-15T10:00:00Z"],
    ["Sync next month", "2026-07-15T10:00:00Z"],
    ["Sync yesterday", "2026-06-14T10:00:00Z"],
    ["Sync tomorrow", "2026-06-16T10:00:00Z"],
  ]) {
    await create(ana, { title, start, end: new Date(Date.parse(start!) + 3600_000).toISOString() });
  }
  // Under way now: still upcoming.
  await create(ana, { title: "Sync now", start: "2026-06-15T08:30:00Z", end: "2026-06-15T09:30:00Z" });

  expect(titles(await search(ana, "sync"))).toEqual(["Sync now", "Sync tomorrow", "Sync next month", "Sync yesterday", "Sync last year"]);
});

test("a repeating event is found once, at its next occurrence", async () => {
  // Mondays at 10:00 since March; now is Monday 2026-06-15T09:00Z.
  const standup = await create(ana, {
    title: "Standup",
    start: "2026-03-02T10:00:00Z",
    end: "2026-03-02T10:15:00Z",
    rrule: "FREQ=WEEKLY",
  });
  expect(await search(ana, "standup")).toEqual([
    expect.objectContaining({
      eventId: standup.id,
      title: "Standup",
      start: "2026-06-15T10:00:00.000Z",
      end: "2026-06-15T10:15:00.000Z",
      originalStart: "2026-06-15T10:00:00.000Z",
    }),
  ]);

  // Once today's has ended, next week's is the next one.
  calendar.clock.set("2026-06-15T10:15:00Z");
  expect(await search(ana, "standup")).toMatchObject([{ start: "2026-06-22T10:00:00.000Z" }]);
});

test("the next occurrence skips cancelled ones and follows changed ones", async () => {
  const standup = await create(ana, {
    title: "Standup",
    start: "2026-03-02T10:00:00Z",
    end: "2026-03-02T10:15:00Z",
    rrule: "FREQ=WEEKLY",
  });
  const occurrence = (start: string, scope = "this") => `/events/${standup.id}?${new URLSearchParams({ occurrence: start, scope })}`;
  // Today's is cancelled, next week's renamed, the one after moved a day earlier.
  expect((await api(ana, "DELETE", occurrence("2026-06-15T10:00:00Z"))).status).toBe(204);
  expect((await api(ana, "PATCH", occurrence("2026-06-22T10:00:00Z"), { title: "Retro" })).status).toBe(200);
  expect(
    (await api(ana, "PATCH", occurrence("2026-06-29T10:00:00Z"), { start: "2026-06-28T10:00:00Z", end: "2026-06-28T10:15:00Z" })).status,
  ).toBe(200);

  expect(await search(ana, "standup")).toMatchObject([
    { eventId: standup.id, start: "2026-06-28T10:00:00.000Z", originalStart: "2026-06-29T10:00:00.000Z" },
  ]);
  expect(await search(ana, "retro")).toMatchObject([
    { eventId: standup.id, title: "Retro", start: "2026-06-22T10:00:00.000Z", originalStart: "2026-06-22T10:00:00.000Z" },
  ]);
});

test("a changed occurrence's own description is searched", async () => {
  const standup = await create(ana, {
    title: "Standup",
    start: "2026-03-02T10:00:00Z",
    end: "2026-03-02T10:15:00Z",
    rrule: "FREQ=WEEKLY",
  });
  const at = new URLSearchParams({ occurrence: "2026-07-06T10:00:00Z", scope: "this" });
  expect((await api(ana, "PATCH", `/events/${standup.id}?${at}`, { description: "demo day" })).status).toBe(200);
  expect(await search(ana, "demo")).toMatchObject([{ eventId: standup.id, start: "2026-07-06T10:00:00.000Z" }]);
});

test("a repeating event that has ended is found at its last occurrence", async () => {
  await create(ana, {
    title: "Course",
    start: "2026-01-05T18:00:00Z",
    end: "2026-01-05T20:00:00Z",
    rrule: "FREQ=WEEKLY;COUNT=4",
  });
  await create(ana, { title: "Course final", start: "2026-02-20T18:00:00Z", end: "2026-02-20T19:00:00Z" });
  expect(await search(ana, "course")).toMatchObject([
    { title: "Course final", start: "2026-02-20T18:00:00.000Z" },
    { title: "Course", start: "2026-01-26T18:00:00.000Z", originalStart: "2026-01-26T18:00:00.000Z" },
  ]);
});

test("an all-day repeating event's next occurrence counts in the User's zone", async () => {
  // At 11:00Z it is still Monday the 15th in UTC, already Tuesday the
  // 16th in Kiritimati (UTC+14).
  calendar.clock.set("2026-06-15T11:00:00Z");
  await create(ana, { title: "Gym", allDay: true, start: "2026-06-01", end: "2026-06-02", rrule: "FREQ=DAILY" });
  expect(await search(ana, "gym")).toMatchObject([{ start: "2026-06-15", end: "2026-06-16", originalStart: "2026-06-15T00:00:00.000Z" }]);
  expect((await api(ana, "PATCH", "/me", { timeZone: "Pacific/Kiritimati" })).status).toBe(200);
  expect(await search(ana, "gym")).toMatchObject([{ start: "2026-06-16" }]);
});

test("a private occurrence of a shared repeating event isn't found by a viewer", async () => {
  const bo = await signedIn("bo");
  const team = await newCalendar(bo, "Team");
  await share(bo, team, "ana", "viewer");
  const weekly = await create(bo, {
    title: "Weekly",
    calendarId: team,
    start: "2026-03-02T10:00:00Z",
    end: "2026-03-02T10:15:00Z",
    rrule: "FREQ=WEEKLY",
  });
  const at = new URLSearchParams({ occurrence: "2026-06-15T10:00:00Z", scope: "this" });
  expect((await api(bo, "PATCH", `/events/${weekly.id}?${at}`, { visibility: "private", title: "Weekly 1:1" })).status).toBe(200);

  expect(await search(ana, "weekly")).toMatchObject([{ start: "2026-06-22T10:00:00.000Z" }]);
  expect(await search(ana, "1:1")).toEqual([]);
  expect(await search(bo, "1:1")).toMatchObject([{ start: "2026-06-15T10:00:00.000Z" }]);
});

async function newCalendar(browser: Browser, name: string): Promise<string> {
  const res = await api(browser, "POST", "/calendars", { name });
  expect(res.status, res.body).toBe(201);
  return JSON.parse(res.body).id;
}

async function share(owner: Browser, calendarId: string, username: string, role: string) {
  const res = await api(owner, "POST", `/calendars/${calendarId}/shares`, { username, role });
  expect(res.status, res.body).toBe(200);
}

test("searches every calendar the User can see, and only what their role lets them read", async () => {
  const bo = await signedIn("bo");
  const cy = await signedIn("cy");
  const at = { start: "2026-06-16T12:00:00Z", end: "2026-06-16T13:00:00Z" };

  await create(ana, { title: "Offsite in my own calendar", ...at });
  const hidden = await newCalendar(ana, "Side");
  await api(ana, "PATCH", `/calendars/${hidden}`, { hidden: true });
  await create(ana, { title: "Offsite in a hidden calendar", calendarId: hidden, ...at });

  const shared = await newCalendar(bo, "Team");
  await share(bo, shared, "ana", "viewer");
  await create(bo, { title: "Offsite planning", calendarId: shared, ...at });
  await create(bo, { title: "Offsite private", visibility: "private", calendarId: shared, ...at });

  const busy = await newCalendar(bo, "Bo busy");
  await share(bo, busy, "ana", "freebusy");
  await create(bo, { title: "Offsite free/busy only", calendarId: busy, ...at });

  await create(bo, { title: "Offsite in Bo's unshared calendar", ...at });
  await create(cy, { title: "Offsite of a stranger", ...at });

  expect(titles(await search(ana, "offsite")).sort()).toEqual([
    "Offsite in a hidden calendar",
    "Offsite in my own calendar",
    "Offsite planning",
  ]);
  // A word only in a private event's title finds nothing, not even a busy block.
  expect(await search(ana, "private")).toEqual([]);
  // Bo, the owner, finds his private event.
  expect(titles(await search(bo, "private"))).toEqual(["Offsite private"]);
});

test("a blank query is refused, and a session is needed", async () => {
  for (const q of ["", "   "]) {
    const res = await api(ana, "GET", `/search?${new URLSearchParams({ q })}`);
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_query" });
  }
  const res = await calendar.browser().json("GET", `${calendar.config.appUrl}/api/search?q=x`);
  expect(res.status).toBe(401);
});

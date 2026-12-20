import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Moving an event to another calendar and duplicating it, through the API.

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

const standUp = {
  title: "Stand-up",
  start: "2026-06-16T09:00:00Z",
  end: "2026-06-16T09:30:00Z",
  timeZone: "Europe/Prague",
  location: "Room 1",
  description: "Daily.",
  showAs: "free",
  visibility: "private",
};

async function signedIn(username: string): Promise<Browser> {
  hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return browser;
}

function api(browser: Browser, method: string, path: string, body?: unknown) {
  return browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function create(browser: Browser, event: Record<string, unknown> = standUp) {
  const res = await api(browser, "POST", "/events", event);
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as Record<string, unknown> & { id: string; calendarId: string };
}

async function newCalendar(browser: Browser, name: string): Promise<string> {
  const res = await api(browser, "POST", "/calendars", { name });
  expect(res.status).toBe(201);
  return JSON.parse(res.body).id;
}

async function read(browser: Browser, id: string) {
  return JSON.parse((await api(browser, "GET", `/events/${id}`)).body);
}

test("an event moves to another of the User's calendars, keeping everything else", async () => {
  const ana = await signedIn("ana");
  const event = await create(ana);
  const work = await newCalendar(ana, "Work");

  const res = await api(ana, "PATCH", `/events/${event.id}`, { calendarId: work });

  expect(res.status).toBe(200);
  expect(JSON.parse(res.body)).toEqual({ ...event, calendarId: work });
  expect(await read(ana, event.id)).toEqual({ ...event, calendarId: work });
});

test("an event can't be moved to a calendar the User can't edit, and stays where it was", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const event = await create(ana);
  const bens = await newCalendar(ben, "Ben's");

  for (const calendarId of [bens, "00000000-0000-4000-8000-000000000000", "not-a-uuid"]) {
    const res = await api(ana, "PATCH", `/events/${event.id}`, { calendarId });
    expect(res.status, calendarId).toBe(404);
  }
  expect((await api(ana, "PATCH", `/events/${event.id}`, { calendarId: 42 })).status).toBe(400);
  expect(await read(ana, event.id)).toEqual(event);
});

test("another User can't move a User's event into their own calendar", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const event = await create(ana);
  const bens = await newCalendar(ben, "Ben's");

  expect((await api(ben, "PATCH", `/events/${event.id}`, { calendarId: bens })).status).toBe(404);
  expect(await read(ana, event.id)).toEqual(event);
});

async function share(owner: Browser, calendarId: string, username: string, role: string) {
  expect((await api(owner, "POST", `/calendars/${calendarId}/shares`, { username, role })).status).toBe(200);
}

test("an editor of a shared calendar can move their event into it and back out", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const team = await newCalendar(ana, "Team");
  await share(ana, team, "ben", "editor");
  const event = await create(ben);

  const into = await api(ben, "PATCH", `/events/${event.id}`, { calendarId: team });
  expect(into.status).toBe(200);
  // The organizer is the owner of the calendar the event is in.
  expect(await read(ana, event.id)).toEqual({ ...event, calendarId: team, organizer: { sub: expect.any(String), username: "ana" } });

  const back = await api(ben, "PATCH", `/events/${event.id}`, { calendarId: event.calendarId });
  expect(back.status).toBe(200);
  expect((await api(ana, "GET", `/events/${event.id}`)).status).toBe(404);
});

test("a viewer can neither move their event into the calendar nor move its events out", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const team = await newCalendar(ana, "Team");
  await share(ana, team, "ben", "viewer");
  const bens = await create(ben);
  const anas = await create(ana, { ...standUp, visibility: "default", calendarId: team });

  expect((await api(ben, "PATCH", `/events/${bens.id}`, { calendarId: team })).status).toBe(403);
  expect(await read(ben, bens.id)).toEqual(bens);
  expect((await api(ben, "PATCH", `/events/${anas.id}`, { calendarId: bens.calendarId })).status).toBe(403);
  expect(await read(ana, anas.id)).toEqual(anas);
});

test("a viewer can't duplicate an event into a calendar they only view", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const team = await newCalendar(ana, "Team");
  await share(ana, team, "ben", "viewer");
  const event = await create(ana, { ...standUp, visibility: "default", calendarId: team });

  expect((await api(ben, "POST", `/events/${event.id}/duplicate`, {})).status).toBe(403);
});

test("duplicating an event makes a separate copy in the same calendar", async () => {
  const ana = await signedIn("ana");
  const work = await newCalendar(ana, "Work");
  const event = await create(ana, { ...standUp, calendarId: work });

  const res = await api(ana, "POST", `/events/${event.id}/duplicate`, {});

  expect(res.status).toBe(201);
  const copy = JSON.parse(res.body);
  expect(copy).toEqual({ ...event, id: expect.any(String) });
  expect(copy.id).not.toBe(event.id);
  expect(await read(ana, copy.id)).toEqual(copy);

  // The copy is its own event.
  await api(ana, "PATCH", `/events/${copy.id}`, { title: "Copy" });
  expect(await read(ana, event.id)).toEqual(event);
});

test("only an event the User can see can be duplicated", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const event = await create(ana);

  expect((await api(ben, "POST", `/events/${event.id}/duplicate`, {})).status).toBe(404);
  expect((await api(ana, "POST", "/events/not-a-uuid/duplicate", {})).status).toBe(404);
});

test("a duplicate request must be JSON, which keeps cross-site forms out", async () => {
  const ana = await signedIn("ana");
  const event = await create(ana);

  expect((await api(ana, "POST", `/events/${event.id}/duplicate`)).status).toBe(400);
});

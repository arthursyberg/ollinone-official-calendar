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

const WEEK = { start: "2026-06-15T00:00:00Z", end: "2026-06-22T00:00:00Z", timeZone: "UTC" };

const standUp = {
  title: "Stand-up",
  start: "2026-06-16T09:00:00Z",
  end: "2026-06-16T09:30:00Z",
  timeZone: "Europe/Prague",
};

async function signedIn(username: string): Promise<{ sub: string; browser: Browser }> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, browser };
}

function api(browser: Browser, method: string, path: string, body?: unknown) {
  return browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function create(browser: Browser, event: Record<string, unknown> = standUp) {
  const res = await api(browser, "POST", "/events", event);
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as Record<string, unknown> & { id: string };
}

async function occurrences(browser: Browser, range: Record<string, string> = WEEK) {
  const res = await api(browser, "GET", `/occurrences?${new URLSearchParams(range)}`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body).occurrences as Record<string, unknown>[];
}

async function defaultCalendarId(browser: Browser): Promise<string> {
  const res = await api(browser, "GET", "/calendars");
  return JSON.parse(res.body).calendars.find((c: { isDefault: boolean }) => c.isDefault).id;
}

test("an event created without a calendar lands in the default calendar with sensible defaults", async () => {
  const { sub, browser } = await signedIn("ana");

  const event = await create(browser);

  expect(event).toEqual({
    id: expect.any(String),
    calendarId: await defaultCalendarId(browser),
    title: "Stand-up",
    start: "2026-06-16T09:00:00.000Z",
    end: "2026-06-16T09:30:00.000Z",
    timeZone: "Europe/Prague",
    endTimeZone: "Europe/Prague",
    allDay: false,
    location: "",
    description: "",
    showAs: "busy",
    visibility: "default",
    rrule: null,
    kind: "event",
    declineMessage: "",
    silenceNotifications: false,
    createdBy: { sub, username: "ana" },
    organizer: { sub, username: "ana" },
    guestPermissions: { seeGuests: true, invite: true, modify: false },
    guests: [],
    emailGuests: [],
  });
});

test("the week's occurrences include the User's events in that range", async () => {
  const { browser } = await signedIn("ana");
  const event = await create(browser);

  expect(await occurrences(browser)).toEqual([
    {
      eventId: event.id,
      calendarId: event.calendarId,
      title: "Stand-up",
      start: "2026-06-16T09:00:00.000Z",
      end: "2026-06-16T09:30:00.000Z",
      timeZone: "Europe/Prague",
      endTimeZone: "Europe/Prague",
      allDay: false,
      location: "",
      showAs: "busy",
      visibility: "default",
      kind: "event",
    },
  ]);
});

test("occurrences come in start order and cover events overlapping the range's edges, not touching it", async () => {
  const { browser } = await signedIn("ana");
  await create(browser, { ...standUp, title: "Late", start: "2026-06-21T23:00:00Z", end: "2026-06-22T01:00:00Z" });
  await create(browser, { ...standUp, title: "Early", start: "2026-06-14T23:00:00Z", end: "2026-06-15T01:00:00Z" });
  await create(browser, { ...standUp, title: "Ends at start", start: "2026-06-14T23:00:00Z", end: "2026-06-15T00:00:00Z" });
  await create(browser, { ...standUp, title: "Starts at end", start: "2026-06-22T00:00:00Z", end: "2026-06-22T01:00:00Z" });
  await create(browser, { ...standUp, title: "Next week", start: "2026-06-23T09:00:00Z", end: "2026-06-23T10:00:00Z" });

  expect((await occurrences(browser)).map((o) => o.title)).toEqual(["Early", "Late"]);
});

test("an occurrence query needs a valid range and time zone", async () => {
  const { browser } = await signedIn("ana");
  const bad = [
    {},
    { ...WEEK, timeZone: "" },
    { ...WEEK, timeZone: "Mars/Olympus" },
    { ...WEEK, start: "yesterday" },
    { ...WEEK, start: WEEK.end, end: WEEK.start },
    { ...WEEK, end: "2030-01-01T00:00:00Z" },
  ];

  for (const range of bad) {
    const res = await api(browser, "GET", `/occurrences?${new URLSearchParams(range)}`);
    expect(res.status, JSON.stringify(range)).toBe(400);
  }
});

test("every field of an event can be edited", async () => {
  const { browser } = await signedIn("ana");
  const event = await create(browser);
  const changes = {
    title: "Planning",
    start: "2026-06-17T13:00:00+02:00",
    end: "2026-06-17T15:00:00+02:00",
    timeZone: "America/New_York",
    endTimeZone: "America/Chicago",
    location: "Room 4",
    description: "Bring the roadmap.",
    showAs: "free",
    visibility: "private",
  };

  const res = await api(browser, "PATCH", `/events/${event.id}`, changes);

  expect(res.status).toBe(200);
  const expected = { ...event, ...changes, start: "2026-06-17T11:00:00.000Z", end: "2026-06-17T13:00:00.000Z" };
  expect(JSON.parse(res.body)).toEqual(expected);
  const read = await api(browser, "GET", `/events/${event.id}`);
  expect(JSON.parse(read.body)).toEqual(expected);
});

test("an edit changes only the fields it names", async () => {
  const { browser } = await signedIn("ana");
  const event = await create(browser, { ...standUp, location: "Room 1" });

  const res = await api(browser, "PATCH", `/events/${event.id}`, { title: "Daily" });

  expect(JSON.parse(res.body)).toEqual({ ...event, title: "Daily" });
});

test("a deleted event is gone", async () => {
  const { browser } = await signedIn("ana");
  const event = await create(browser);

  const res = await api(browser, "DELETE", `/events/${event.id}`);

  expect(res.status).toBe(204);
  expect(await occurrences(browser)).toEqual([]);
  expect((await api(browser, "GET", `/events/${event.id}`)).status).toBe(404);
  expect((await api(browser, "DELETE", `/events/${event.id}`)).status).toBe(404);
});

test("invalid events are refused and nothing is saved", async () => {
  const { browser } = await signedIn("ana");
  const bad = [
    { ...standUp, end: standUp.start },
    { ...standUp, end: "2026-06-16T08:00:00Z" },
    { ...standUp, start: "next Tuesday" },
    { ...standUp, start: "2026-06-16T09:00:00" },
    { ...standUp, timeZone: "Mars/Olympus" },
    { ...standUp, showAs: "maybe" },
    { ...standUp, visibility: "secret" },
    { ...standUp, title: 42 },
    { ...standUp, title: "x".repeat(1001) },
    { title: "No times" },
  ];

  for (const event of bad) {
    const res = await api(browser, "POST", "/events", event);
    expect(res.status, JSON.stringify(event)).toBe(400);
    expect(JSON.parse(res.body).error).toBe("invalid_event");
  }
  const notJson = await browser.json("POST", `${calendar.config.appUrl}/api/events`);
  expect(notJson.status).toBe(400);
  expect(await occurrences(browser)).toEqual([]);
});

test("an edit that would end the event before it starts is refused", async () => {
  const { browser } = await signedIn("ana");
  const event = await create(browser);

  const res = await api(browser, "PATCH", `/events/${event.id}`, { start: "2026-06-16T10:00:00Z" });

  expect(res.status).toBe(400);
  expect(JSON.parse((await api(browser, "GET", `/events/${event.id}`)).body)).toEqual(event);
});

test("another User can neither see nor change a User's events or calendars", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const event = await create(ana.browser);
  const anasCalendar = await defaultCalendarId(ana.browser);

  expect(await occurrences(ben.browser)).toEqual([]);
  expect((await api(ben.browser, "GET", `/events/${event.id}`)).status).toBe(404);
  expect((await api(ben.browser, "PATCH", `/events/${event.id}`, { title: "Mine" })).status).toBe(404);
  expect((await api(ben.browser, "DELETE", `/events/${event.id}`)).status).toBe(404);
  expect((await api(ben.browser, "POST", "/events", { ...standUp, calendarId: anasCalendar })).status).toBe(404);
  expect(JSON.parse((await api(ana.browser, "GET", `/events/${event.id}`)).body)).toEqual(event);
});

test("an event can be created in a calendar the User names", async () => {
  const { browser } = await signedIn("ana");
  const calendarId = await defaultCalendarId(browser);

  const event = await create(browser, { ...standUp, calendarId });

  expect(event.calendarId).toBe(calendarId);
});

test("unknown or malformed event ids are 404", async () => {
  const { browser } = await signedIn("ana");

  expect((await api(browser, "GET", "/events/not-a-uuid")).status).toBe(404);
  expect((await api(browser, "GET", "/events/00000000-0000-4000-8000-000000000000")).status).toBe(404);
});

test("the events API needs a session", async () => {
  const browser = calendar.browser();

  const res = await api(browser, "POST", "/events", standUp);

  expect(res.status).toBe(401);
});

test("User Deletion erases the User's events and calendars", async () => {
  const { sub, browser } = await signedIn("ana");
  const ben = await signedIn("ben");
  await create(browser);
  await create(ben.browser);
  const before = await defaultCalendarId(browser);

  hub.deleteUser(sub);
  expect((await hub.sendNotice(calendar, { type: "user.deleted", subject: sub })).status).toBe(204);

  // Signing in again with the same sub (a restored Hub backup) finds nothing left.
  hub.restoreUser(sub, "ana");
  const again = calendar.browser();
  await signIn(calendar, hub, again, "ana");
  expect(await occurrences(again)).toEqual([]);
  expect(await defaultCalendarId(again)).not.toBe(before);
  expect(await occurrences(ben.browser)).toHaveLength(1);
});

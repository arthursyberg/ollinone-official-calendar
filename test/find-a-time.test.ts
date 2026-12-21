import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Find a time, through the JSON API: other Users' busy blocks side by side,
// and suggested slots that fit everyone's working hours.

let hub: StandInHub;
let calendar: RunningCalendar;

beforeEach(async () => {
  hub = await startStandInHub();
  // Monday 15 June 2026, 06:00 UTC.
  hub.clock.set("2026-06-15T06:00:00Z");
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
});

interface Person {
  sub: string;
  username: string;
  browser: Browser;
}

interface FreeBusy {
  people: {
    sub: string;
    username: string;
    hidden: boolean;
    timeZone: string | null;
    workingHours: { start: string; end: string; days: number[] } | null;
    busy: { start: string; end: string }[] | null;
  }[];
  suggestions: { start: string; end: string }[];
}

function api(person: Person, method: string, path: string, body?: unknown) {
  return person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function ok(person: Person, method: string, path: string, body?: unknown) {
  const res = await api(person, method, path, body);
  expect(res.status, `${method} ${path}: ${res.body}`).toBeLessThan(300);
  return JSON.parse(res.body || "null");
}

async function signedIn(username: string, timeZone = "UTC"): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  const person = { sub, username, browser };
  if (timeZone !== "UTC") await ok(person, "PATCH", "/me", { timeZone });
  return person;
}

function event(person: Person, fields: Record<string, unknown>) {
  return ok(person, "POST", "/events", { title: "Secret plan", location: "Room 4", timeZone: "UTC", ...fields });
}

async function freeBusy(person: Person, query: Record<string, string>): Promise<FreeBusy> {
  return ok(person, "GET", `/free-busy?${new URLSearchParams(query)}`);
}

const MONDAY = { start: "2026-06-15T00:00:00Z", end: "2026-06-16T00:00:00Z" };

test("an invitee's busy times show as blocks only, never what they are", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  await event(ben, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T11:00:00Z" });
  await event(ben, { start: "2026-06-15T13:00:00Z", end: "2026-06-15T14:00:00Z", visibility: "private" });
  // Overlapping blocks merge, so nothing tells two events apart.
  await event(ben, { start: "2026-06-15T13:30:00Z", end: "2026-06-15T15:00:00Z" });

  const answer = await freeBusy(ana, { users: "ben", ...MONDAY });

  const bens = answer.people.find((p) => p.username === "ben")!;
  expect(bens).toEqual({
    sub: ben.sub,
    username: "ben",
    hidden: false,
    timeZone: "UTC",
    workingHours: { start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5] },
    busy: [
      { start: "2026-06-15T10:00:00.000Z", end: "2026-06-15T11:00:00.000Z" },
      { start: "2026-06-15T13:00:00.000Z", end: "2026-06-15T15:00:00.000Z" },
    ],
  });
  expect(JSON.stringify(answer)).not.toMatch(/Secret|Room 4/);
});

test("free events, declined invitations and calendars shared with them don't make someone busy", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  await event(ben, { start: "2026-06-15T08:00:00Z", end: "2026-06-15T09:00:00Z", showAs: "free" });
  // A repeating busy event with Monday's occurrence changed to free.
  const daily = await event(ben, { start: "2026-06-14T12:00:00Z", end: "2026-06-14T12:30:00Z", rrule: "FREQ=DAILY;COUNT=2" });
  await ok(ben, "PATCH", `/events/${daily.id}?occurrence=2026-06-15T12:00:00.000Z&scope=this`, { showAs: "free" });
  // ben accepts one invitation and declines another.
  const accepted = await event(cy, { start: "2026-06-15T14:00:00Z", end: "2026-06-15T15:00:00Z", guests: ["ben"] });
  await ok(ben, "PATCH", `/events/${accepted.id}/invitation`, { response: "accepted" });
  const declined = await event(cy, { start: "2026-06-15T16:00:00Z", end: "2026-06-15T17:00:00Z", guests: ["ben"] });
  await ok(ben, "PATCH", `/events/${declined.id}/invitation`, { response: "declined" });
  // cy's calendar shared with ben is cy's time, not ben's.
  const cys = await ok(cy, "POST", "/calendars", { name: "Team" });
  await ok(cy, "POST", `/calendars/${cys.id}/shares`, { username: "ben", role: "editor" });
  await event(cy, { calendarId: cys.id, start: "2026-06-15T18:00:00Z", end: "2026-06-15T19:00:00Z" });
  // An all-day busy event on ben's own calendar covers Tuesday in his zone.
  await event(ben, { allDay: true, start: "2026-06-16", end: "2026-06-17" });

  const answer = await freeBusy(ana, { users: "ben", start: MONDAY.start, end: "2026-06-17T00:00:00Z" });

  expect(answer.people.find((p) => p.username === "ben")!.busy).toEqual([
    { start: "2026-06-15T14:00:00.000Z", end: "2026-06-15T15:00:00.000Z" },
    { start: "2026-06-16T00:00:00.000Z", end: "2026-06-17T00:00:00.000Z" },
  ]);
});

test("the asking User comes first; unknown usernames are left out", async () => {
  const ana = await signedIn("ana");
  await signedIn("ben");
  await event(ana, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T11:00:00Z" });

  const answer = await freeBusy(ana, { users: "ben,nobody,ana", ...MONDAY });

  expect(answer.people.map((p) => p.username)).toEqual(["ana", "ben"]);
  expect(answer.people[0]!.busy).toEqual([{ start: "2026-06-15T10:00:00.000Z", end: "2026-06-15T11:00:00.000Z" }]);
});

test("a User who hides their free/busy shows nothing, and suggestions don't wait for them", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  await event(ben, { start: "2026-06-15T09:00:00Z", end: "2026-06-15T17:00:00Z" });
  expect((await ok(ben, "PATCH", "/settings", { shareFreeBusy: false })).shareFreeBusy).toBe(false);

  const answer = await freeBusy(ana, { users: "ben", ...MONDAY });

  expect(answer.people[1]).toEqual({ sub: ben.sub, username: "ben", hidden: true, timeZone: null, workingHours: null, busy: null });
  expect(answer.suggestions[0]).toEqual({ start: "2026-06-15T09:00:00.000Z", end: "2026-06-15T10:00:00.000Z" });
  // ben still sees his own.
  const own = await freeBusy(ben, { ...MONDAY });
  expect(own.people[0]).toMatchObject({ hidden: false, busy: [{ start: "2026-06-15T09:00:00.000Z", end: "2026-06-15T17:00:00.000Z" }] });
});

test("suggestions fit everyone's working hours in their own zones and avoid their busy times", async () => {
  // ana in Prague (UTC+2 in June) works 09:00-17:00 = 07:00-15:00 UTC;
  // ben in New York (UTC-4) works 08:00-12:00 = 12:00-16:00 UTC.
  const ana = await signedIn("ana", "Europe/Prague");
  const ben = await signedIn("ben", "America/New_York");
  await ok(ben, "PATCH", "/settings", { workingHours: { start: "08:00", end: "12:00", days: [1, 2, 3, 4, 5] } });
  await event(ana, { start: "2026-06-15T13:00:00Z", end: "2026-06-15T13:30:00Z" });

  const answer = await freeBusy(ana, { users: "ben", ...MONDAY, duration: "60" });

  expect(answer.people.map((p) => [p.timeZone, p.workingHours?.start])).toEqual([
    ["Europe/Prague", "09:00"],
    ["America/New_York", "08:00"],
  ]);
  expect(answer.suggestions).toEqual([
    { start: "2026-06-15T12:00:00.000Z", end: "2026-06-15T13:00:00.000Z" },
    { start: "2026-06-15T13:30:00.000Z", end: "2026-06-15T14:30:00.000Z" },
    { start: "2026-06-15T14:00:00.000Z", end: "2026-06-15T15:00:00.000Z" },
  ]);
});

test("suggestions skip non-working days and times already past", async () => {
  const ana = await signedIn("ana");
  hub.clock.set("2026-06-19T15:10:00Z"); // Friday afternoon

  const answer = await freeBusy(ana, { start: "2026-06-19T00:00:00Z", end: "2026-06-22T12:00:00Z", duration: "90" });

  expect(answer.suggestions[0]).toEqual({ start: "2026-06-19T15:30:00.000Z", end: "2026-06-19T17:00:00.000Z" });
  // Saturday and Sunday are not working days; Monday 09:00 is next.
  expect(answer.suggestions[1]).toEqual({ start: "2026-06-22T09:00:00.000Z", end: "2026-06-22T10:30:00.000Z" });
});

test("malformed queries are refused", async () => {
  const ana = await signedIn("ana");
  for (const query of [
    {},
    { start: MONDAY.start },
    { start: MONDAY.end, end: MONDAY.start },
    { start: "2026-06-15T00:00:00", end: MONDAY.end },
    { start: "2026-06-01T00:00:00Z", end: "2026-07-03T00:00:00Z" },
    { ...MONDAY, duration: "2" },
    { ...MONDAY, duration: "abc" },
    { ...MONDAY, users: Array.from({ length: 21 }, (_, i) => `u${i}`).join(",") },
  ]) {
    const res = await api(ana, "GET", `/free-busy?${new URLSearchParams(query as Record<string, string>)}`);
    expect(res.status, JSON.stringify(query)).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_query" });
  }
  const signedOut = await calendar.browser().json("GET", `${calendar.config.appUrl}/api/free-busy?${new URLSearchParams(MONDAY)}`);
  expect(signedOut.status).toBe(401);
});

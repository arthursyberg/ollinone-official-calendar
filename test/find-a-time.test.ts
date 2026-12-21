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

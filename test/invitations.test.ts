import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Inviting other Users to events, through the JSON API.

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

interface Person {
  sub: string;
  username: string;
  browser: Browser;
}

interface EventJson {
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  organizer: { sub: string; username: string } | null;
  guestPermissions: { seeGuests: boolean; invite: boolean; modify: boolean };
  guests: { sub: string; username: string; response: string; proposal: unknown }[];
  invitation?: { response: string; hidden: boolean };
}

function api(person: Person, method: string, path: string, body?: unknown) {
  return person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function signedIn(username: string): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, username, browser };
}

async function defaultCalendar(person: Person): Promise<string> {
  const res = await api(person, "GET", "/calendars");
  return (JSON.parse(res.body).calendars as { id: string; isDefault: boolean; role: string }[]).find((c) => c.isDefault && c.role === "owner")!.id;
}

async function createEvent(person: Person, fields: Record<string, unknown> = {}) {
  const res = await api(person, "POST", "/events", {
    title: "Planning",
    start: "2026-06-16T09:00:00Z",
    end: "2026-06-16T10:00:00Z",
    timeZone: "UTC",
    location: "Room 4",
    ...fields,
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as EventJson;
}

async function invite(person: Person, eventId: string, username: string) {
  const res = await api(person, "POST", `/events/${eventId}/guests`, { username });
  expect(res.status).toBe(200);
  return JSON.parse(res.body);
}

async function event(person: Person, id: string, occurrence?: string) {
  const res = await api(person, "GET", `/events/${id}${occurrence ? `?occurrence=${occurrence}` : ""}`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as EventJson;
}

async function respond(person: Person, id: string, body: Record<string, unknown>) {
  return api(person, "PATCH", `/events/${id}/invitation`, body);
}

const WEEK = new URLSearchParams({ start: "2026-06-15T00:00:00Z", end: "2026-06-22T00:00:00Z", timeZone: "UTC" });

async function occurrences(person: Person) {
  const res = await api(person, "GET", `/occurrences?${WEEK}`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body).occurrences as Record<string, unknown>[];
}

test("an invitation appears on the guest's default calendar, unanswered", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const planning = await createEvent(ana, { visibility: "private" });

  const guest = await invite(ana, planning.id, "ben");

  expect(guest).toEqual({ sub: ben.sub, username: "ben", response: "needsAction", proposal: null });
  const bensDefault = await defaultCalendar(ben);
  expect(await occurrences(ben)).toEqual([
    expect.objectContaining({ eventId: planning.id, calendarId: bensDefault, title: "Planning", location: "Room 4", invitation: { response: "needsAction" } }),
  ]);
  const seen = await event(ben, planning.id);
  expect(seen).toMatchObject({
    title: "Planning",
    calendarId: bensDefault,
    organizer: { sub: ana.sub, username: "ana" },
    invitation: { response: "needsAction", hidden: false },
    guests: [{ sub: ben.sub, username: "ben", response: "needsAction", proposal: null }],
  });
  const organizers = await event(ana, planning.id);
  expect(organizers.guests).toEqual([{ sub: ben.sub, username: "ben", response: "needsAction", proposal: null }]);
  expect(organizers.invitation).toBeUndefined();
  expect(organizers.guestPermissions).toEqual({ seeGuests: true, invite: true, modify: false });
});

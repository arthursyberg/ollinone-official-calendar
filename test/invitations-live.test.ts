import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser, EventStream } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Live updates for invitations: guests hear of the events they're invited
// to, and the organizer's side hears guests answer.

let hub: StandInHub;
let calendar: RunningCalendar;
const streams: EventStream[] = [];

beforeEach(async () => {
  hub = await startStandInHub();
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
});

afterEach(async () => {
  for (const s of streams.splice(0)) s.close();
  await calendar?.stop();
  await hub?.stop();
});

const QUIET_MS = 600;

interface Person {
  sub: string;
  browser: Browser;
}

function api(person: Person, method: string, path: string, body?: unknown) {
  return person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function signedIn(username: string): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, browser };
}

async function listen(person: Person): Promise<EventStream> {
  const stream = await person.browser.events(`${calendar.config.appUrl}/api/updates`);
  streams.push(stream);
  expect(await stream.nextOf("ready")).not.toBeNull();
  return stream;
}

async function changes(stream: EventStream, ms = QUIET_MS): Promise<(string | null)[]> {
  return (await stream.collect(ms)).filter((e) => e.event === "change").map((e) => JSON.parse(e.data).calendarId);
}

/** Waits for any `change`; false if none comes. */
async function hearsAny(stream: EventStream): Promise<boolean> {
  return (await stream.nextOf("change", 10_000)) !== null;
}

async function createEvent(person: Person, fields: Record<string, unknown> = {}) {
  const res = await api(person, "POST", "/events", {
    title: "Planning",
    start: "2026-06-16T09:00:00Z",
    end: "2026-06-16T10:00:00Z",
    timeZone: "UTC",
    ...fields,
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as { id: string; calendarId: string };
}

test("a guest hears of being invited, of changes to the event and of it being cancelled; others hear nothing", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const standup = await createEvent(ana, { rrule: "FREQ=DAILY;COUNT=5" });
  const bens = await listen(ben);
  const cys = await listen(cy);

  expect((await api(ana, "POST", `/events/${standup.id}/guests`, { username: "ben" })).status).toBe(200);
  expect(await hearsAny(bens)).toBe(true);

  await api(ana, "PATCH", `/events/${standup.id}`, { title: "Standup" });
  expect(await hearsAny(bens)).toBe(true);

  // One occurrence changing touches only the series' exceptions.
  await api(ana, "PATCH", `/events/${standup.id}?occurrence=2026-06-17T09:00:00Z&scope=this`, { title: "Standup (long)" });
  expect(await hearsAny(bens)).toBe(true);

  await api(ana, "DELETE", `/events/${standup.id}`);
  expect(await hearsAny(bens)).toBe(true);

  expect(await changes(cys)).toEqual([]);
});

test("the organizer hears a guest answer and propose; the other guests hear only when they may see it", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const planning = await createEvent(ana, { guests: ["ben", "cy"] });
  const anas = await listen(ana);

  await api(ben, "PATCH", `/events/${planning.id}/invitation`, { response: "accepted" });
  expect(await changes(anas)).toContain(planning.calendarId);

  await api(ben, "PUT", `/events/${planning.id}/proposal`, { start: "2026-06-17T09:00:00Z", end: "2026-06-17T10:00:00Z" });
  expect(await changes(anas)).toContain(planning.calendarId);

  // Cy sees the guest list, so hears Ben's answer.
  const cys = await listen(cy);
  await api(ben, "PATCH", `/events/${planning.id}/invitation`, { response: "declined" });
  expect(await hearsAny(cys)).toBe(true);
});

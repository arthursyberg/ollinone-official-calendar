import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser, EventStream } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Live updates: the SSE stream at /api/updates tells each open browser
// when something it can see has changed, so it can fetch again.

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

/** How long to wait to be fairly sure a change was not sent. */
const QUIET_MS = 600;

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

/** Opens the person's stream and waits until it's live. */
async function listen(person: Person): Promise<EventStream> {
  const stream = await person.browser.events(`${calendar.config.appUrl}/api/updates`);
  streams.push(stream);
  expect(stream.status).toBe(200);
  expect(stream.headers.get("content-type")).toMatch(/^text\/event-stream/);
  expect(await stream.nextOf("ready")).not.toBeNull();
  return stream;
}

/** Waits for a `change` naming `calendarId`; false if none comes. */
async function hears(stream: EventStream, calendarId: string): Promise<boolean> {
  for (;;) {
    const e = await stream.nextOf("change");
    if (e === null) return false;
    if (JSON.parse(e.data).calendarId === calendarId) return true;
  }
}

/** The calendars named by `change` events arriving within `ms`. */
async function changes(stream: EventStream, ms = QUIET_MS): Promise<(string | null)[]> {
  return (await stream.collect(ms)).filter((e) => e.event === "change").map((e) => JSON.parse(e.data).calendarId);
}

async function createCalendar(person: Person, name: string) {
  const res = await api(person.browser, "POST", "/calendars", { name });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as { id: string };
}

async function share(owner: Person, calendarId: string, username: string, role: string) {
  expect((await api(owner.browser, "POST", `/calendars/${calendarId}/shares`, { username, role })).status).toBe(200);
}

async function createEvent(person: Person, calendarId: string, fields: Record<string, unknown> = {}) {
  const res = await api(person.browser, "POST", "/events", {
    title: "Review",
    start: "2026-06-16T09:00:00Z",
    end: "2026-06-16T10:00:00Z",
    timeZone: "UTC",
    calendarId,
    ...fields,
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as { id: string };
}

async function editEvent(person: Person, id: string, changes: Record<string, unknown>) {
  expect((await api(person.browser, "PATCH", `/events/${id}`, changes)).status).toBe(200);
}

test("the stream needs a session", async () => {
  const stream = await calendar.browser().events(`${calendar.config.appUrl}/api/updates`);

  expect(stream.status).toBe(401);
  expect(JSON.parse(await stream.body())).toEqual({ error: "sign_in_required" });
});

test("everyone who can see a calendar hears about changes to its events", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = await createCalendar(ana, "Work");
  await share(ana, work.id, "ben", "viewer");
  const bens = await listen(ben);
  const anas = await listen(ana);

  const review = await createEvent(ana, work.id);
  expect(await hears(bens, work.id)).toBe(true);
  expect(await hears(anas, work.id)).toBe(true);

  await editEvent(ana, review.id, { title: "Review (moved)" });
  expect(await hears(bens, work.id)).toBe(true);

  expect((await api(ana.browser, "DELETE", `/events/${review.id}`)).status).toBe(204);
  expect(await hears(bens, work.id)).toBe(true);
});

test("nobody hears about calendars they can't see", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const own = await createCalendar(ana, "Private");
  const bens = await listen(ben);

  await createEvent(ana, own.id);
  await api(ana.browser, "PATCH", `/calendars/${own.id}`, { name: "Still private" });

  expect(await changes(bens)).toEqual([]);
});

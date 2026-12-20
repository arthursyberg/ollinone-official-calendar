import { setTimeout as sleep } from "node:timers/promises";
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
    const e = await stream.nextOf("change", 10_000);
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

test("a viewer hears about a private event only when its busy block changes", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = await createCalendar(ana, "Work");
  await share(ana, work.id, "ben", "viewer");
  const doctor = await createEvent(ana, work.id, { title: "Doctor", visibility: "private" });
  const bens = await listen(ben);

  await editEvent(ana, doctor.id, { title: "Dentist", location: "Elm St", description: "Bring the card" });
  expect(await changes(bens)).toEqual([]);

  await editEvent(ana, doctor.id, { start: "2026-06-16T11:00:00Z", end: "2026-06-16T12:00:00Z" });
  expect(await hears(bens, work.id)).toBe(true);

  // Made public, the details are the viewer's to see.
  await editEvent(ana, doctor.id, { visibility: "public" });
  expect(await hears(bens, work.id)).toBe(true);
});

test("a free/busy member hears only about busy blocks", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = await createCalendar(ana, "Work");
  await share(ana, work.id, "ben", "freebusy");
  const review = await createEvent(ana, work.id);
  const bens = await listen(ben);

  await editEvent(ana, review.id, { title: "Review (draft)", visibility: "private" });
  const lunch = await createEvent(ana, work.id, { title: "Lunch", showAs: "free" });
  await editEvent(ana, lunch.id, { start: "2026-06-16T12:00:00Z", end: "2026-06-16T13:00:00Z" });
  expect((await api(ana.browser, "DELETE", `/events/${lunch.id}`)).status).toBe(204);
  expect(await changes(bens)).toEqual([]);

  await editEvent(ana, review.id, { end: "2026-06-16T10:30:00Z" });
  expect(await hears(bens, work.id)).toBe(true);
  await editEvent(ana, review.id, { showAs: "free" });
  expect(await hears(bens, work.id)).toBe(true);
});

test("being shared a calendar, losing it and its changes all reach the recipient", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const work = await createCalendar(ana, "Work");
  await share(ana, work.id, "cy", "viewer");
  const bens = await listen(ben);
  const cys = await listen(cy);

  await share(ana, work.id, "ben", "viewer");
  expect(await hears(bens, work.id)).toBe(true);
  // Someone else being added changes nothing Cy sees.
  expect(await changes(cys)).toEqual([]);

  expect((await api(ana.browser, "PATCH", `/calendars/${work.id}`, { name: "Office" })).status).toBe(200);
  expect(await hears(bens, work.id)).toBe(true);
  expect(await hears(cys, work.id)).toBe(true);

  expect((await api(ana.browser, "DELETE", `/calendars/${work.id}/shares/${ben.sub}`)).status).toBe(204);
  expect(await hears(bens, work.id)).toBe(true);

  expect((await api(ana.browser, "DELETE", `/calendars/${work.id}`)).status).toBe(204);
  expect(await hears(cys, work.id)).toBe(true);
});

test("a User's own preferences reach their other browsers, not other people", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = await createCalendar(ana, "Work");
  await share(ana, work.id, "ben", "viewer");
  const anas = await listen(ana);
  const bensOther = calendar.browser();
  await signIn(calendar, hub, bensOther, "ben");
  const bens = await listen({ sub: ben.sub, browser: bensOther });

  expect((await api(ben.browser, "PATCH", `/calendars/${work.id}`, { hidden: true, color: "#d50000" })).status).toBe(200);

  expect(await hears(bens, work.id)).toBe(true);
  expect(await changes(anas)).toEqual([]);
});

/** "ended" if the stream ends within `ms`, else "open". */
function endsWithin(stream: EventStream, ms: number) {
  return Promise.race([stream.ended.then(() => "ended"), sleep(ms).then(() => "open")]);
}

test("the stream ends when its session is signed out", async () => {
  const ana = await signedIn("ana");
  const stream = await listen(ana);

  await ana.browser.post(`${calendar.config.appUrl}/auth/sign-out`, {}, { follow: false });

  expect(await endsWithin(stream, 2000)).toBe("ended");
});

test("the stream ends when the Hub refuses to renew its session", async () => {
  const ana = await signedIn("ana");
  const stream = await listen(ana);

  hub.restrict(ana.sub);
  calendar.clock.advance(16 * 60 * 1000);

  expect(await endsWithin(stream, 3000)).toBe("ended");
  const again = await ana.browser.events(`${calendar.config.appUrl}/api/updates`);
  expect(again.status).toBe(401);
});

test("the stream ends when the User is deleted", async () => {
  const ana = await signedIn("ana");
  const stream = await listen(ana);

  hub.deleteUser(ana.sub);
  const res = await hub.sendNotice(calendar, { type: "user.deleted", subject: ana.sub });
  expect(res.status).toBeLessThan(300);

  expect(await endsWithin(stream, 2000)).toBe("ended");
});

test("stopping Calendar ends open streams at once", async () => {
  const ana = await signedIn("ana");
  const stream = await listen(ana);

  const started = Date.now();
  await calendar.stop();

  expect(await endsWithin(stream, 100)).toBe("ended");
  // Well inside the grace period that would cut long-lived connections.
  expect(Date.now() - started).toBeLessThan(2000);
});

test("a session the Hub can't renew right now keeps its stream", async () => {
  const ana = await signedIn("ana");
  const stream = await listen(ana);

  hub.failRefresh("server_error");
  calendar.clock.advance(16 * 60 * 1000);

  expect(await endsWithin(stream, 1500)).toBe("open");
});

test("a User's task changes reach only their own streams", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const anas = await listen(ana);
  const bens = await listen(ben);
  await changes(anas);
  await changes(bens);

  const res = await api(ana.browser, "POST", "/tasks", { title: "Buy milk", dueDate: "2026-06-16" });
  expect(res.status).toBe(201);
  const { id } = JSON.parse(res.body) as { id: string };
  expect(await changes(anas)).toContain(null);

  expect((await api(ana.browser, "PATCH", `/tasks/${id}`, { completed: true })).status).toBe(200);
  expect(await changes(anas)).toContain(null);

  expect((await api(ana.browser, "DELETE", `/tasks/${id}`)).status).toBe(204);
  expect(await changes(anas)).toContain(null);

  expect(await changes(bens)).toEqual([]);
});

test("one occurrence of a repeating event cancelled or changed is heard; a free/busy member doesn't hear a new title", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const work = await createCalendar(ana, "Work");
  await share(ana, work.id, "ben", "viewer");
  await share(ana, work.id, "cy", "freebusy");
  const standup = await createEvent(ana, work.id, { rrule: "FREQ=DAILY;COUNT=5" });
  const bens = await listen(ben);
  const cys = await listen(cy);
  await changes(bens);
  await changes(cys);
  const at = (scope: string) => `/events/${standup.id}?${new URLSearchParams({ occurrence: "2026-06-17T09:00:00.000Z", scope })}`;

  expect((await api(ana.browser, "PATCH", at("this"), { title: "Demo" })).status).toBe(200);
  expect(await hears(bens, work.id)).toBe(true);
  expect(await changes(cys)).toEqual([]);

  expect((await api(ana.browser, "DELETE", at("this"))).status).toBe(204);
  expect(await hears(bens, work.id)).toBe(true);
  expect(await hears(cys, work.id)).toBe(true);

  // Saving the series as it is changes nothing anyone hears of.
  await changes(bens);
  expect((await api(ana.browser, "PATCH", `/events/${standup.id}`, { title: "Review" })).status).toBe(200);
  expect(await changes(bens)).toEqual([]);
});

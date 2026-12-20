import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// User Deletion of a User whose calendars are shared, or who made events in
// others' calendars, through the Notice endpoint and the JSON API.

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
  isDefault: boolean;
  role: string;
  owner: { sub: string; username: string } | null;
}

interface Person {
  sub: string;
  browser: Browser;
}

const DAY = 24 * 60 * 60 * 1000;

function api(browser: Browser, method: string, path: string, body?: unknown) {
  return browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function signedIn(username: string): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, browser };
}

async function calendars(browser: Browser) {
  const res = await api(browser, "GET", "/calendars");
  expect(res.status).toBe(200);
  return JSON.parse(res.body).calendars as CalendarJson[];
}

async function createCalendar(browser: Browser, name: string) {
  const res = await api(browser, "POST", "/calendars", { name });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as CalendarJson;
}

async function share(owner: Browser, calendarId: string, username: string, role: string) {
  const res = await api(owner, "POST", `/calendars/${calendarId}/shares`, { username, role });
  expect(res.status).toBe(200);
  // Shares made on different days, so "longest-standing" is unambiguous.
  calendar.clock.advance(DAY);
}

async function createEvent(browser: Browser, calendarId: string, title = "Review") {
  const res = await api(browser, "POST", "/events", {
    title,
    start: "2026-06-16T09:00:00Z",
    end: "2026-06-16T10:00:00Z",
    timeZone: "UTC",
    calendarId,
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as { id: string; createdBy: unknown };
}

async function event(browser: Browser, id: string) {
  const res = await api(browser, "GET", `/events/${id}`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as { title: string; createdBy: unknown };
}

async function erase(sub: string) {
  hub.deleteUser(sub);
  const res = await hub.sendNotice(calendar, { type: "user.deleted", subject: sub });
  expect(res.status).toBe(204);
}

test("events say who created them", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const team = await createCalendar(ana.browser, "Team");
  await share(ana.browser, team.id, "ben", "editor");

  const bens = await createEvent(ben.browser, team.id);

  expect(bens.createdBy).toEqual({ sub: ben.sub, username: "ben" });
  expect((await event(ana.browser, bens.id)).createdBy).toEqual({ sub: ben.sub, username: "ben" });
});

test("a shared calendar passes to its longest-standing editor, events and all", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const dan = await signedIn("dan");
  const [anasDefault] = await calendars(ana.browser);
  await share(ana.browser, anasDefault!.id, "ben", "viewer");
  await share(ana.browser, anasDefault!.id, "cy", "editor");
  await share(ana.browser, anasDefault!.id, "dan", "editor");
  const anas = await createEvent(ana.browser, anasDefault!.id, "Ana's");
  const dans = await createEvent(dan.browser, anasDefault!.id, "Dan's");

  await erase(ana.sub);

  const cys = await calendars(cy.browser);
  expect(cys.map((c) => [c.name, c.role, c.isDefault])).toEqual([
    ["cy", "owner", true],
    ["ana", "owner", false],
  ]);
  expect(cys[1]).toMatchObject({ id: anasDefault!.id, owner: { sub: cy.sub, username: "cy" } });
  // Cy manages it now: the owner is never listed among the shares.
  const shares = await api(cy.browser, "GET", `/calendars/${anasDefault!.id}/shares`);
  expect(JSON.parse(shares.body)).toEqual({
    shares: [
      { sub: ben.sub, username: "ben", role: "viewer" },
      { sub: dan.sub, username: "dan", role: "editor" },
    ],
  });
  expect((await api(cy.browser, "PATCH", `/calendars/${anasDefault!.id}`, { name: "Team" })).status).toBe(200);
  expect((await calendars(ben.browser))[1]).toMatchObject({ name: "Team", role: "viewer", owner: { sub: cy.sub, username: "cy" } });
  expect((await calendars(dan.browser))[1]).toMatchObject({ name: "Team", role: "editor" });
  // Ana's events stay, credited to "deleted user".
  expect(await event(ben.browser, anas.id)).toMatchObject({ title: "Ana's", createdBy: null });
  expect(await event(ben.browser, dans.id)).toMatchObject({ title: "Dan's", createdBy: { sub: dan.sub, username: "dan" } });
  // Cy's own default stays where new events land.
  const created = await api(cy.browser, "POST", "/events", {
    start: "2026-06-16T11:00:00Z",
    end: "2026-06-16T12:00:00Z",
    timeZone: "UTC",
  });
  expect(JSON.parse(created.body).calendarId).toBe(cys[0]!.id);
});

test("a shared calendar without editors stays read-only for its viewers, owned by no one", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const work = await createCalendar(ana.browser, "Work");
  const review = await createEvent(ana.browser, work.id);
  await share(ana.browser, work.id, "ben", "viewer");
  await share(ana.browser, work.id, "cy", "freebusy");

  await erase(ana.sub);

  expect((await calendars(ben.browser))[1]).toEqual({
    id: work.id,
    name: "Work",
    color: expect.any(String),
    description: "",
    isDefault: false,
    hidden: false,
    role: "viewer",
    owner: null,
  });
  expect(await event(ben.browser, review.id)).toMatchObject({ title: "Review", createdBy: null });
  for (const [method, path, body] of [
    ["PATCH", `/events/${review.id}`, { title: "Mine" }],
    ["DELETE", `/events/${review.id}`, undefined],
    ["POST", "/events", { start: "2026-06-16T11:00:00Z", end: "2026-06-16T12:00:00Z", timeZone: "UTC", calendarId: work.id }],
    ["PATCH", `/calendars/${work.id}`, { name: "Mine" }],
    ["DELETE", `/calendars/${work.id}`, undefined],
    ["GET", `/calendars/${work.id}/shares`, undefined],
    ["POST", `/calendars/${work.id}/shares`, { username: "cy", role: "editor" }],
  ] as const) {
    const res = await api(ben.browser, method, path, body);
    expect([method, path, res.status]).toEqual([method, path, 403]);
  }
  expect((await calendars(cy.browser))[1]).toMatchObject({ id: work.id, role: "freebusy", owner: null });
  const week = new URLSearchParams({ start: "2026-06-15T00:00:00Z", end: "2026-06-22T00:00:00Z", timeZone: "UTC" });
  const seen = JSON.parse((await api(cy.browser, "GET", `/occurrences?${week}`)).body).occurrences;
  expect(seen).toMatchObject([{ calendarId: work.id, busyOnly: true, title: "" }]);

  // Each can still set their own color and leave.
  expect((await api(ben.browser, "PATCH", `/calendars/${work.id}`, { color: "#d50000" })).status).toBe(200);
  expect((await api(ben.browser, "DELETE", `/calendars/${work.id}/shares/${ben.sub}`)).status).toBe(204);
  expect((await api(cy.browser, "DELETE", `/calendars/${work.id}/shares/${cy.sub}`)).status).toBe(204);
  expect((await calendars(ben.browser)).map((c) => c.name)).toEqual(["ben"]);
  expect((await calendars(cy.browser)).map((c) => c.name)).toEqual(["cy"]);
});

test("events a User made in others' calendars stay, credited to deleted user", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const [bensDefault] = await calendars(ben.browser);
  await share(ben.browser, bensDefault!.id, "ana", "editor");
  const anas = await createEvent(ana.browser, bensDefault!.id, "Planning");

  await erase(ana.sub);

  expect(await event(ben.browser, anas.id)).toMatchObject({ title: "Planning", createdBy: null });
  expect(JSON.parse((await api(ben.browser, "GET", `/calendars/${bensDefault!.id}/shares`)).body)).toEqual({ shares: [] });
  // Ben edits it like any other.
  expect((await api(ben.browser, "PATCH", `/events/${anas.id}`, { title: "Planning (kept)" })).status).toBe(200);
});

test("the erased User's unshared calendars go, and a restored User gets none back", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const [anasDefault] = await calendars(ana.browser);
  const team = await createCalendar(ana.browser, "Team");
  await createEvent(ana.browser, anasDefault!.id, "Private");
  await share(ana.browser, team.id, "ben", "editor");

  await erase(ana.sub);

  hub.restoreUser(ana.sub, "ana");
  const again = calendar.browser();
  await signIn(calendar, hub, again, "ana");
  const list = await calendars(again);
  expect(list.map((c) => c.name)).toEqual(["ana"]);
  expect([anasDefault!.id, team.id]).not.toContain(list[0]!.id);
  expect((await calendars(ben.browser)).map((c) => [c.name, c.role])).toEqual([
    ["ben", "owner"],
    ["Team", "owner"],
  ]);
});

test("a repeated Notice changes nothing more, and a forged one changes nothing", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const team = await createCalendar(ana.browser, "Team");
  await share(ana.browser, team.id, "ben", "editor");
  await share(ana.browser, team.id, "cy", "editor");

  for (const options of [{ signWith: "another-key" as const }, { tamper: true }, { signature: null }]) {
    const forged = await hub.sendNotice(calendar, { type: "user.deleted", subject: ana.sub }, options);
    expect(forged.status).toBe(401);
  }
  const elsewhere = await hub.sendNotice(calendar, { type: "user.deleted", subject: ana.sub, app: "fyi.ollinone.helpwiki" });
  expect(elsewhere.status).toBe(400);
  expect((await calendars(ana.browser)).map((c) => [c.name, c.role])).toEqual([
    ["ana", "owner"],
    ["Team", "owner"],
  ]);

  await erase(ana.sub);
  await erase(ana.sub);

  expect((await calendars(ben.browser))[1]).toMatchObject({ name: "Team", role: "owner" });
  expect((await calendars(cy.browser))[1]).toMatchObject({ name: "Team", role: "editor", owner: { sub: ben.sub } });
});

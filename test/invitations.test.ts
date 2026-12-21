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

  expect(guest).toEqual({ sub: ben.sub, username: "ben", response: "needsAction", message: null, proposal: null });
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
    guests: [{ sub: ben.sub, username: "ben", response: "needsAction", message: null, proposal: null }],
  });
  const organizers = await event(ana, planning.id);
  expect(organizers.guests).toEqual([{ sub: ben.sub, username: "ben", response: "needsAction", message: null, proposal: null }]);
  expect(organizers.invitation).toBeUndefined();
  expect(organizers.guestPermissions).toEqual({ seeGuests: true, invite: true, modify: false });
});

test("a guest answers yes, no or maybe, and the organizer sees each answer", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const planning = await createEvent(ana, { guests: ["ben", "cy"] });

  expect((await respond(ben, planning.id, { response: "accepted" })).status).toBe(200);
  const answer = await respond(cy, planning.id, { response: "tentative" });
  expect(JSON.parse(answer.body)).toEqual({ response: "tentative", hidden: false });

  expect((await event(ana, planning.id)).guests.map((g) => [g.username, g.response])).toEqual([
    ["ben", "accepted"],
    ["cy", "tentative"],
  ]);
  expect((await occurrences(ben))[0]).toMatchObject({ invitation: { response: "accepted" } });
  // Only guests answer, and only with a real answer.
  expect((await respond(ana, planning.id, { response: "accepted" })).status).toBe(404);
  expect((await respond(ben, planning.id, { response: "needsAction" })).status).toBe(400);
  expect((await respond(ben, planning.id, { response: "sure" })).status).toBe(400);
});

test("a declined invitation can be hidden from the guest's views, and shows again when answered otherwise", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const planning = await createEvent(ana, { guests: ["ben"] });

  expect((await respond(ben, planning.id, { hidden: true })).status).toBe(400);
  expect((await respond(ben, planning.id, { response: "declined", hidden: true })).status).toBe(200);

  expect(await occurrences(ben)).toEqual([]);
  expect((await event(ben, planning.id)).invitation).toEqual({ response: "declined", hidden: true });
  expect((await event(ana, planning.id)).guests[0]).toMatchObject({ response: "declined" });

  expect((await respond(ben, planning.id, { response: "accepted" })).status).toBe(200);
  expect((await occurrences(ben)).map((o) => o.invitation)).toEqual([{ response: "accepted" }]);
});

test("a guest proposes a new time, which the organizer accepts or declines", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const planning = await createEvent(ana, { guests: ["ben", "cy"] });

  const proposed = await api(ben, "PUT", `/events/${planning.id}/proposal`, { start: "2026-06-17T14:00:00Z", end: "2026-06-17T15:00:00Z" });
  expect(proposed.status).toBe(200);
  expect(JSON.parse(proposed.body).proposal).toEqual({ start: "2026-06-17T14:00:00.000Z", end: "2026-06-17T15:00:00.000Z" });
  await api(cy, "PUT", `/events/${planning.id}/proposal`, { start: "2026-06-18T08:00:00Z", end: "2026-06-18T09:00:00Z" });

  // Only the organizer side and the guest who proposed see a proposal.
  expect((await event(ana, planning.id)).guests.map((g) => g.proposal !== null)).toEqual([true, true]);
  expect((await event(cy, planning.id)).guests.map((g) => [g.username, g.proposal !== null])).toEqual([
    ["ben", false],
    ["cy", true],
  ]);
  // Guests can't decide.
  expect((await api(cy, "POST", `/events/${planning.id}/guests/${ben.sub}/proposal`, { accept: true })).status).toBe(403);

  const accepted = await api(ana, "POST", `/events/${planning.id}/guests/${ben.sub}/proposal`, { accept: true });
  expect(accepted.status).toBe(200);
  expect(JSON.parse(accepted.body)).toMatchObject({ start: "2026-06-17T14:00:00.000Z", end: "2026-06-17T15:00:00.000Z" });
  expect((await event(ana, planning.id)).guests.map((g) => [g.username, g.response, g.proposal !== null])).toEqual([
    ["ben", "accepted", false],
    ["cy", "needsAction", true],
  ]);
  // Everyone sees the new time.
  expect((await occurrences(cy))[0]).toMatchObject({ start: "2026-06-17T14:00:00.000Z" });

  expect((await api(ana, "POST", `/events/${planning.id}/guests/${cy.sub}/proposal`, { accept: false })).status).toBe(200);
  const after = await event(ana, planning.id);
  expect(after.start).toBe("2026-06-17T14:00:00.000Z");
  expect(after.guests.map((g) => g.proposal)).toEqual([null, null]);
  expect((await api(ana, "POST", `/events/${planning.id}/guests/${cy.sub}/proposal`, { accept: true })).status).toBe(404);
});

test("the organizer chooses whether guests see the guest list, invite others or change the event", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  await signedIn("cy");
  await signedIn("dan");
  const planning = await createEvent(ana, { guests: ["ben", "cy"], guestPermissions: { seeGuests: false, invite: false } });
  expect(planning.guestPermissions).toEqual({ seeGuests: false, invite: false, modify: false });

  expect((await event(ben, planning.id)).guests.map((g) => g.username)).toEqual(["ben"]);
  expect((await api(ben, "POST", `/events/${planning.id}/guests`, { username: "dan" })).status).toBe(403);
  expect((await api(ben, "PATCH", `/events/${planning.id}`, { title: "Ben's planning" })).status).toBe(403);
  expect((await api(ben, "DELETE", `/events/${planning.id}`)).status).toBe(403);

  const changed = await api(ana, "PATCH", `/events/${planning.id}`, { guestPermissions: { seeGuests: true, invite: true, modify: true } });
  expect(JSON.parse(changed.body).guestPermissions).toEqual({ seeGuests: true, invite: true, modify: true });

  expect((await event(ben, planning.id)).guests.map((g) => g.username)).toEqual(["ben", "cy"]);
  expect((await invite(ben, planning.id, "dan")).username).toBe("dan");
  const bensDefault = await defaultCalendar(ben);
  // A guest changes the event (the dialog sends back the calendar it shows), but not where it lives or the permissions.
  expect((await api(ben, "PATCH", `/events/${planning.id}`, { title: "Ben's planning", calendarId: bensDefault })).status).toBe(200);
  expect((await event(ana, planning.id)).title).toBe("Ben's planning");
  expect((await api(ben, "PATCH", `/events/${planning.id}`, { guestPermissions: { modify: false } })).status).toBe(403);
  expect((await api(ben, "PATCH", `/events/${planning.id}`, { calendarId: await defaultCalendar(ana) })).status).toBe(403);
  expect((await api(ben, "DELETE", `/events/${planning.id}`)).status).toBe(403);
  // Removing guests is the organizer's.
  expect((await api(ben, "DELETE", `/events/${planning.id}/guests/${ana.sub}`)).status).toBe(403);
});

test("the organizer removes guests, can't invite themself, and unknown usernames are refused", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const planning = await createEvent(ana, { guests: ["ben"] });

  expect((await api(ana, "POST", `/events/${planning.id}/guests`, { username: "ana" })).status).toBe(400);
  const unknown = await api(ana, "POST", `/events/${planning.id}/guests`, { username: "zed" });
  expect([unknown.status, JSON.parse(unknown.body)]).toEqual([404, { error: "unknown_user" }]);
  expect((await api(ana, "POST", "/events", { title: "x", start: "2026-06-16T09:00:00Z", end: "2026-06-16T10:00:00Z", timeZone: "UTC", guests: ["zed"] })).status).toBe(404);

  expect((await api(ana, "DELETE", `/events/${planning.id}/guests/${ben.sub}`)).status).toBe(204);
  expect(await occurrences(ben)).toEqual([]);
  expect((await api(ben, "GET", `/events/${planning.id}`)).status).toBe(404);
});

test("changes and cancellations reach guests", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const planning = await createEvent(ana, { guests: ["ben"] });

  await api(ana, "PATCH", `/events/${planning.id}`, { start: "2026-06-18T13:00:00Z", end: "2026-06-18T14:00:00Z", title: "Planning (moved)" });
  expect((await occurrences(ben)).map((o) => [o.title, o.start])).toEqual([["Planning (moved)", "2026-06-18T13:00:00.000Z"]]);

  expect((await api(ana, "DELETE", `/events/${planning.id}`)).status).toBe(204);
  expect(await occurrences(ben)).toEqual([]);
});

test("a deleted User is removed from guest lists", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const planning = await createEvent(ana, { guests: ["ben"] });
  await respond(ben, planning.id, { response: "accepted" });

  hub.deleteUser(ben.sub);
  expect((await hub.sendNotice(calendar, { type: "user.deleted", subject: ben.sub })).status).toBe(204);

  expect((await event(ana, planning.id)).guests).toEqual([]);
});

test("a guest of an editable calendar's event sees it once, as their calendar shows it", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const anas = await defaultCalendar(ana);
  expect((await api(ana, "POST", `/calendars/${anas}/shares`, { username: "ben", role: "viewer" })).status).toBe(200);
  const planning = await createEvent(ana, { guests: ["ben"] });

  // A viewer who is also invited sees the invitation, not a second copy.
  expect((await occurrences(ben)).map((o) => [o.eventId, o.calendarId === anas, o.invitation])).toEqual([
    [planning.id, false, { response: "needsAction" }],
  ]);
});

test("splitting a repeating event at an occurrence keeps the guests and their answers on both parts", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const standup = await createEvent(ana, { title: "Standup", rrule: "FREQ=DAILY;COUNT=5", guests: ["ben"] });
  await respond(ben, standup.id, { response: "accepted" });
  await api(ben, "PUT", `/events/${standup.id}/proposal`, { start: "2026-06-19T11:00:00Z", end: "2026-06-19T12:00:00Z", occurrence: "2026-06-19T09:00:00Z" });

  const split = await api(ana, "PATCH", `/events/${standup.id}?occurrence=2026-06-18T09:00:00Z&scope=following`, { title: "Standup (new)" });
  expect(split.status).toBe(200);
  const later = JSON.parse(split.body) as EventJson;

  expect(later.guests).toEqual([
    { sub: ben.sub, username: "ben", response: "accepted", message: null, proposal: { start: "2026-06-19T11:00:00.000Z", end: "2026-06-19T12:00:00.000Z", occurrence: "2026-06-19T09:00:00.000Z" } },
  ]);
  expect((await event(ana, standup.id)).guests).toEqual([{ sub: ben.sub, username: "ben", response: "accepted", message: null, proposal: null }]);
  expect((await occurrences(ben)).map((o) => [o.title, o.invitation])).toEqual([
    ["Standup", { response: "accepted" }],
    ["Standup", { response: "accepted" }],
    ["Standup (new)", { response: "accepted" }],
    ["Standup (new)", { response: "accepted" }],
    ["Standup (new)", { response: "accepted" }],
  ]);
});

test("search finds the events a User is invited to, and events by their guests' names", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  const planning = await createEvent(ana, { visibility: "private", guests: ["ben", "cy"], guestPermissions: { seeGuests: false } });
  const search = async (person: Person, q: string) =>
    JSON.parse((await api(person, "GET", `/search?${new URLSearchParams({ q })}`)).body).results as Record<string, unknown>[];

  expect(await search(ben, "planning")).toEqual([
    expect.objectContaining({ eventId: planning.id, calendarId: await defaultCalendar(ben), invitation: { response: "needsAction" } }),
  ]);
  expect((await search(ana, "cy")).map((r) => r.eventId)).toEqual([planning.id]);
  // Ben may not see the guest list, so Cy's name doesn't find it for him.
  expect(await search(ben, "cy")).toEqual([]);

  await respond(ben, planning.id, { response: "declined", hidden: true });
  expect(await search(ben, "planning")).toEqual([]);
});

test("a proposal for a repeating event names one occurrence, and accepting moves only that one", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const standup = await createEvent(ana, { title: "Standup", rrule: "FREQ=DAILY;COUNT=5", guests: ["ben"] });
  const at = (start: string, end: string, occurrence?: string) => ({ start, end, ...(occurrence ? { occurrence } : {}) });

  expect((await api(ben, "PUT", `/events/${standup.id}/proposal`, at("2026-06-17T11:00:00Z", "2026-06-17T12:00:00Z"))).status).toBe(400);
  const proposal = at("2026-06-17T11:00:00Z", "2026-06-17T12:00:00Z", "2026-06-17T09:00:00Z");
  expect((await api(ben, "PUT", `/events/${standup.id}/proposal`, proposal)).status).toBe(200);
  expect((await api(ana, "POST", `/events/${standup.id}/guests/${ben.sub}/proposal`, { accept: true })).status).toBe(200);

  expect((await occurrences(ben)).map((o) => o.start)).toEqual([
    "2026-06-16T09:00:00.000Z",
    "2026-06-17T11:00:00.000Z",
    "2026-06-18T09:00:00.000Z",
    "2026-06-19T09:00:00.000Z",
    "2026-06-20T09:00:00.000Z",
  ]);
});

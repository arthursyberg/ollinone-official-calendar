import { afterEach, beforeEach, expect, test } from "vitest";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { QUIET_MS, api, eventCreator, ok, pushesTo, quiet, signedInWithDevice } from "./harness/people.ts";

// Invitation notifications: pushes when a User is invited, when an event
// they're invited to changes or is cancelled, and (to the organizer) when
// a guest answers; and each User's choice of which notifications they get.

let hub: StandInHub;
let calendar: RunningCalendar;

beforeEach(async () => {
  hub = await startStandInHub(); // its clock starts at 2026-06-15T09:00:00Z
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
});



const createEvent = eventCreator({ title: "Planning", start: "2026-06-16T10:00:00Z", end: "2026-06-16T11:00:00Z" });


test("inviting a User pushes them an invitation, and nobody else anything", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const event = await createEvent(ana, { location: "Room 2" });

  await ok(ana.browser, "POST", `/events/${event.id}/guests`, { username: "bo" });

  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(1);
  expect(pushesTo(calendar, bo)[0]).toMatchObject({
    type: "invited",
    title: "Invitation: Planning",
    body: "ana invited you · Tue 16 Jun, 10:00 – 11:00 · Room 2",
    url: "https://calendar.hub.test/?view=day&date=2026-06-16",
    eventId: event.id,
  });
  await quiet();
  expect(pushesTo(calendar, ana)).toEqual([]);
  // Inviting again changes nothing, and tells nobody again.
  await ok(ana.browser, "POST", `/events/${event.id}/guests`, { username: "bo" });
  await quiet();
  expect(pushesTo(calendar, bo)).toHaveLength(1);
});

test("a new event's guests are pushed invitations", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const cy = await signedInWithDevice(calendar, hub, "cy");
  const event = await createEvent(ana, { guests: ["bo", "cy"] });

  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(1);
  await expect.poll(() => pushesTo(calendar, cy)).toHaveLength(1);
  expect(pushesTo(calendar, cy)[0]).toMatchObject({ type: "invited", title: "Invitation: Planning", eventId: event.id });
});

test("guests are pushed when the event changes, but not when nothing they'd notice did", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const event = await createEvent(ana, { guests: ["bo"] });
  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(1);

  // The dialog sends every field back; only showing as free changed.
  await ok(ana.browser, "PATCH", `/events/${event.id}`, {
    title: "Planning",
    start: "2026-06-16T10:00:00Z",
    end: "2026-06-16T11:00:00Z",
    timeZone: "UTC",
    showAs: "free",
  });
  await quiet();
  expect(pushesTo(calendar, bo)).toHaveLength(1);

  await ok(ana.browser, "PATCH", `/events/${event.id}`, { start: "2026-06-16T14:00:00Z", end: "2026-06-16T15:00:00Z" });
  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(2);
  expect(pushesTo(calendar, bo)[1]).toMatchObject({
    type: "changed",
    title: "Changed: Planning",
    body: "ana changed it · Tue 16 Jun, 14:00 – 15:00",
    url: "https://calendar.hub.test/?view=day&date=2026-06-16",
    eventId: event.id,
  });
  await quiet();
  expect(pushesTo(calendar, ana)).toEqual([]);
});

test("times are in each guest's own time zone", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  await ok(bo.browser, "PATCH", "/me", { timeZone: "America/New_York" });
  await createEvent(ana, { guests: ["bo"], start: "2026-06-16T02:00:00Z", end: "2026-06-16T03:00:00Z" });

  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(1);
  expect(pushesTo(calendar, bo)[0]).toMatchObject({
    body: "ana invited you · Mon 15 Jun, 22:00 – 23:00",
    url: "https://calendar.hub.test/?view=day&date=2026-06-15",
  });
});

test("a guest allowed to change the event tells the organizer and the other guests, not themself", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const cy = await signedInWithDevice(calendar, hub, "cy");
  const event = await createEvent(ana, { guests: ["bo", "cy"], guestPermissions: { modify: true } });
  await expect.poll(() => pushesTo(calendar, cy)).toHaveLength(1);

  await ok(bo.browser, "PATCH", `/events/${event.id}`, { location: "Room 9" });
  await expect.poll(() => pushesTo(calendar, cy)).toHaveLength(2);
  await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(1);
  expect(pushesTo(calendar, ana)[0]).toMatchObject({ type: "changed", body: "bo changed it · Tue 16 Jun, 10:00 – 11:00 · Room 9" });
  await quiet();
  expect(pushesTo(calendar, bo)).toHaveLength(1);
});

test("guests are pushed when the event is cancelled, or they're uninvited", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const cy = await signedInWithDevice(calendar, hub, "cy");
  const event = await createEvent(ana, { guests: ["bo", "cy"] });
  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(1);
  await expect.poll(() => pushesTo(calendar, cy)).toHaveLength(1);

  expect((await api(ana.browser, "DELETE", `/events/${event.id}/guests/${cy.sub}`)).status).toBe(204);
  await expect.poll(() => pushesTo(calendar, cy)).toHaveLength(2);
  expect(pushesTo(calendar, cy)[1]).toMatchObject({
    type: "cancelled",
    title: "Cancelled: Planning",
    body: "ana removed you from the guests · Tue 16 Jun, 10:00 – 11:00",
  });

  expect((await api(ana.browser, "DELETE", `/events/${event.id}`)).status).toBeLessThan(300);
  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(2);
  expect(pushesTo(calendar, bo)[1]).toMatchObject({
    type: "cancelled",
    title: "Cancelled: Planning",
    body: "ana cancelled it · Tue 16 Jun, 10:00 – 11:00",
    eventId: event.id,
  });
  await quiet();
  expect(pushesTo(calendar, cy)).toHaveLength(2);
  expect(pushesTo(calendar, ana)).toEqual([]);
});

test("cancelling one occurrence of a repeating event tells guests which", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const event = await createEvent(ana, { guests: ["bo"], rrule: "FREQ=DAILY;COUNT=5" });
  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(1);

  const res = await api(ana.browser, "DELETE", `/events/${event.id}?occurrence=2026-06-18T10:00:00.000Z&scope=this`);
  expect(res.status, res.body).toBeLessThan(300);
  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(2);
  expect(pushesTo(calendar, bo)[1]).toMatchObject({
    type: "cancelled",
    body: "ana cancelled Thu 18 Jun",
    url: "https://calendar.hub.test/?view=day&date=2026-06-18",
  });
});

test("the organizer is pushed when a guest answers or proposes a new time", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const event = await createEvent(ana, { guests: ["bo"] });

  await ok(bo.browser, "PATCH", `/events/${event.id}/invitation`, { response: "accepted" });
  await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(1);
  expect(pushesTo(calendar, ana)[0]).toMatchObject({ type: "answered", title: "bo accepted: Planning", body: "Tue 16 Jun, 10:00 – 11:00", eventId: event.id });

  // The same answer again tells nobody.
  await ok(bo.browser, "PATCH", `/events/${event.id}/invitation`, { response: "accepted" });
  await quiet();
  expect(pushesTo(calendar, ana)).toHaveLength(1);

  await ok(bo.browser, "PUT", `/events/${event.id}/proposal`, { start: "2026-06-17T10:00:00Z", end: "2026-06-17T11:00:00Z" });
  await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(2);
  expect(pushesTo(calendar, ana)[1]).toMatchObject({
    type: "proposed",
    title: "bo proposed a new time: Planning",
    body: "Wed 17 Jun, 10:00 – 11:00",
    url: "https://calendar.hub.test/?view=day&date=2026-06-17",
  });

  // Accepting it moves the event: the guest hears it changed.
  await ok(ana.browser, "POST", `/events/${event.id}/guests/${bo.sub}/proposal`, { accept: true });
  await expect.poll(() => pushesTo(calendar, bo).map((p) => p.type)).toEqual(["invited", "changed"]);
});

test("invitation notifications are pushes only: no in-page reminder alert", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const event = await createEvent(ana);
  const stream = await bo.browser.events(`${calendar.config.appUrl}/api/updates`);
  try {
    expect(await stream.nextOf("ready")).not.toBeNull();
    await ok(ana.browser, "POST", `/events/${event.id}/guests`, { username: "bo" });
    await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(1);
    expect((await stream.collect(QUIET_MS)).filter((e) => e.event === "reminder")).toEqual([]);
  } finally {
    stream.close();
  }
});

const ALL_ON = { reminders: true, invitations: true, changes: true, answers: true };

test("a User gets every kind of notification until they choose otherwise, and only they see their choice", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  expect(await ok(ana.browser, "GET", "/notification-preferences")).toEqual(ALL_ON);

  expect(await ok(ana.browser, "PATCH", "/notification-preferences", { changes: false })).toEqual({ ...ALL_ON, changes: false });
  expect(await ok(ana.browser, "PATCH", "/notification-preferences", { answers: false })).toEqual({ ...ALL_ON, changes: false, answers: false });
  expect(await ok(ana.browser, "GET", "/notification-preferences")).toEqual({ ...ALL_ON, changes: false, answers: false });
  expect(await ok(bo.browser, "GET", "/notification-preferences")).toEqual(ALL_ON);

  for (const bad of [{ changes: "no" }, { reminders: null }, [], "x"]) {
    const res = await api(ana.browser, "PATCH", "/notification-preferences", bad);
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_preferences" });
  }
  expect(await ok(ana.browser, "GET", "/notification-preferences")).toEqual({ ...ALL_ON, changes: false, answers: false });
  expect((await calendar.browser().json("GET", `${calendar.config.appUrl}/api/notification-preferences`)).status).toBe(401);
});

test("each kind of notification a User turns off stops, and the others still come", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  await ok(bo.browser, "PATCH", "/notification-preferences", { invitations: false });
  await ok(ana.browser, "PATCH", "/notification-preferences", { answers: false });

  const event = await createEvent(ana, { guests: ["bo"] });
  await ok(bo.browser, "PATCH", `/events/${event.id}/invitation`, { response: "declined" });
  await quiet();
  expect(pushesTo(calendar, bo)).toEqual([]);
  expect(pushesTo(calendar, ana)).toEqual([]);

  // Changes still come to bo; then he turns those off too.
  await ok(ana.browser, "PATCH", `/events/${event.id}`, { title: "Planning v2" });
  await expect.poll(() => pushesTo(calendar, bo).map((p) => p.type)).toEqual(["changed"]);
  await ok(bo.browser, "PATCH", "/notification-preferences", { changes: false });
  await ok(ana.browser, "DELETE", `/events/${event.id}`);
  await quiet();
  expect(pushesTo(calendar, bo).map((p) => p.type)).toEqual(["changed"]);
});

test("a User who turns reminders off gets no reminder push or in-page alert", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  await ok(ana.browser, "PATCH", "/notification-preferences", { reminders: false });
  const event = await createEvent(ana, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });
  const stream = await ana.browser.events(`${calendar.config.appUrl}/api/updates`);
  try {
    expect(await stream.nextOf("ready")).not.toBeNull();
    calendar.clock.set("2026-06-15T09:50:00Z");
    expect((await stream.collect(QUIET_MS * 2)).filter((e) => e.event === "reminder")).toEqual([]);
    expect(pushesTo(calendar, ana)).toEqual([]);
  } finally {
    stream.close();
  }
});

test("User Deletion erases the User's notification choices", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  await ok(ana.browser, "PATCH", "/notification-preferences", { reminders: false });
  hub.deleteUser(ana.sub);
  expect((await hub.sendNotice(calendar, { type: "user.deleted", subject: ana.sub })).status).toBeLessThan(300);

  hub.restoreUser(ana.sub, "ana");
  const again = calendar.browser();
  await signIn(calendar, hub, again, "ana");
  expect(await ok(again, "GET", "/notification-preferences")).toEqual(ALL_ON);
});

test("an invitation's push gives its time the way the guest's language writes it", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo", { language: "de-DE" });

  await createEvent(ana, { guests: ["bo"] });

  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(1);
  expect(pushesTo(calendar, bo)[0]).toMatchObject({ title: "Invitation: Planning", body: "ana invited you · Di., 16. Juni, 10:00 – 11:00" });
});

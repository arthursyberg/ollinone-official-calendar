import { afterEach, beforeEach, expect, test } from "vitest";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { QUIET_MS, api, eventCreator, ok, pushesTo, quiet, signedInWithDevice, type PersonWithDevice } from "./harness/people.ts";

// Reminders: a User's own reminders on events and default reminders per
// calendar, delivered by Web Push to their devices (and in-page, see
// test/reminders-ui.test.ts) when they come due on Calendar's clock.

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



const createEvent = eventCreator({ title: "Standup" });


function at(iso: string) {
  calendar.clock.set(iso);
}

test("a reminder is pushed to the User's device when it comes due, not before", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const event = await createEvent(ana.browser, {
    title: "Dentist",
    location: "Main St 4",
    start: "2026-06-15T10:00:00Z",
    end: "2026-06-15T10:30:00Z",
  });
  expect(await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] })).toEqual({ reminders: [10], useDefault: false });

  at("2026-06-15T09:49:00Z");
  await quiet();
  expect(pushesTo(calendar, ana)).toEqual([]);

  at("2026-06-15T09:50:00Z");
  await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(1);
  expect(pushesTo(calendar, ana)[0]).toMatchObject({
    type: "reminder",
    title: "Dentist",
    body: "Mon 15 Jun, 10:00 – 10:30 · Main St 4",
    url: "https://calendar.hub.test/?view=day&date=2026-06-15",
    eventId: event.id,
    start: "2026-06-15T10:00:00.000Z",
    minutes: 10,
  });
  // Signed with Calendar's VAPID key.
  const { publicKey } = await ok(ana.browser, "GET", "/devices");
  expect(calendar.push.received[0]!.vapidKey).toBe(publicKey);
  expect(calendar.push.refused).toEqual([]);

  // Once only, and the device shows when it was last reached.
  at("2026-06-15T10:30:00Z");
  await quiet();
  expect(pushesTo(calendar, ana)).toHaveLength(1);
  const { devices } = await ok(ana.browser, "GET", "/devices");
  expect(devices[0].lastUsedAt).toBe("2026-06-15T09:50:00.000Z");
});

test("a reminder also reaches the User's open browsers on the live updates stream, and nobody else's", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const event = await createEvent(ana.browser, { title: "Dentist", start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });
  const anaStream = await ana.browser.events(`${calendar.config.appUrl}/api/updates`);
  const boStream = await bo.browser.events(`${calendar.config.appUrl}/api/updates`);
  try {
    expect(await anaStream.nextOf("ready")).not.toBeNull();
    expect(await boStream.nextOf("ready")).not.toBeNull();

    at("2026-06-15T09:50:00Z");
    const alert = await anaStream.nextOf("reminder", 10_000);
    expect(JSON.parse(alert!.data)).toMatchObject({ type: "reminder", title: "Dentist", eventId: event.id, start: "2026-06-15T10:00:00.000Z" });
    expect((await boStream.collect(QUIET_MS)).filter((e) => e.event === "reminder")).toEqual([]);
  } finally {
    anaStream.close();
    boStream.close();
  }
});

test("an event can have several reminders, and every device of the User gets each", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const phone = calendar.push.subscribe();
  await ok(ana.browser, "POST", "/devices", { ...phone, name: "Phone" });
  const event = await createEvent(ana.browser, { start: "2026-06-16T09:30:00Z", end: "2026-06-16T09:45:00Z" });
  expect(await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [1440, 0, 10, 10] })).toEqual({
    reminders: [0, 10, 1440],
    useDefault: false,
  });

  for (const [time, count] of [
    ["2026-06-15T09:30:00Z", 1],
    ["2026-06-16T09:20:00Z", 2],
    ["2026-06-16T09:30:00Z", 3],
  ] as const) {
    at(time);
    await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(count);
    await expect.poll(() => calendar.push.received.filter((p) => p.endpoint === phone.endpoint)).toHaveLength(count);
  }
  expect(pushesTo(calendar, ana).map((p) => p.minutes)).toEqual([1440, 10, 0]);
});

test("a calendar's default reminders apply to its events, until an event sets its own", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const event = await createEvent(ana.browser, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T11:00:00Z" });
  expect(await ok(ana.browser, "GET", `/events/${event.id}/reminders`)).toEqual({ reminders: [], useDefault: true });

  expect(await ok(ana.browser, "PUT", `/calendars/${event.calendarId}/reminders`, { reminders: [30, 5] })).toEqual({ reminders: [5, 30] });
  expect(await ok(ana.browser, "GET", `/calendars/${event.calendarId}/reminders`)).toEqual({ reminders: [5, 30] });
  expect(await ok(ana.browser, "GET", `/events/${event.id}/reminders`)).toEqual({ reminders: [5, 30], useDefault: true });

  at("2026-06-15T09:30:00Z");
  await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(1);

  // No reminders on this event: the default 5 minutes doesn't come.
  expect(await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [] })).toEqual({ reminders: [], useDefault: false });
  at("2026-06-15T09:55:00Z");
  await quiet();
  expect(pushesTo(calendar, ana)).toHaveLength(1);

  // Back to the defaults.
  expect(await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: null })).toEqual({ reminders: [5, 30], useDefault: true });
});

test("reminders are each User's own: members of a shared calendar get theirs, never a free/busy member", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const cy = await signedInWithDevice(calendar, hub, "cy");
  const [own] = (await ok(ana.browser, "GET", "/calendars")).calendars;
  await ok(ana.browser, "POST", `/calendars/${own.id}/shares`, { username: "bo", role: "viewer" });
  await ok(ana.browser, "POST", `/calendars/${own.id}/shares`, { username: "cy", role: "freebusy" });
  const event = await createEvent(ana.browser, { title: "Team lunch", start: "2026-06-15T12:00:00Z", end: "2026-06-15T13:00:00Z" });
  const secret = await createEvent(ana.browser, { title: "Doctor", visibility: "private", start: "2026-06-15T12:00:00Z", end: "2026-06-15T13:00:00Z" });

  // Bo's defaults for Ana's calendar, and their own reminder on the lunch.
  await ok(bo.browser, "PUT", `/calendars/${own.id}/reminders`, { reminders: [60] });
  await ok(bo.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [15] });
  expect(await ok(ana.browser, "GET", `/events/${event.id}/reminders`)).toEqual({ reminders: [], useDefault: true });
  // A private event is only a busy block to Bo, and Cy sees busy blocks only.
  expect((await api(bo.browser, "PUT", `/events/${secret.id}/reminders`, { reminders: [15] })).status).toBe(404);
  expect((await api(cy.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [15] })).status).toBe(404);
  expect((await api(cy.browser, "PUT", `/calendars/${own.id}/reminders`, { reminders: [15] })).status).toBe(403);

  at("2026-06-15T11:00:00Z");
  await quiet();
  // Bo's defaults gave way to their own reminder on the lunch, and the private event reminds Bo of nothing.
  expect(pushesTo(calendar, bo)).toEqual([]);
  at("2026-06-15T11:45:00Z");
  await expect.poll(() => pushesTo(calendar, bo)).toHaveLength(1);
  expect(pushesTo(calendar, bo)[0]).toMatchObject({ title: "Team lunch", minutes: 15 });
  await quiet();
  expect(pushesTo(calendar, ana)).toEqual([]);
  expect(pushesTo(calendar, cy)).toEqual([]);
});

test("an invited User is reminded by their own default calendar's defaults, until they decline", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const [boCalendar] = (await ok(bo.browser, "GET", "/calendars")).calendars;
  await ok(bo.browser, "PUT", `/calendars/${boCalendar.id}/reminders`, { reminders: [30] });
  const meeting = await createEvent(ana.browser, { title: "Planning", start: "2026-06-15T12:00:00Z", end: "2026-06-15T13:00:00Z" });
  const lunch = await createEvent(ana.browser, { title: "Lunch", start: "2026-06-15T12:00:00Z", end: "2026-06-15T13:00:00Z" });
  for (const event of [meeting, lunch]) await ok(ana.browser, "POST", `/events/${event.id}/guests`, { username: "bo" });
  expect(await ok(bo.browser, "GET", `/events/${meeting.id}/reminders`)).toEqual({ reminders: [30], useDefault: true });
  await ok(bo.browser, "PATCH", `/events/${lunch.id}/invitation`, { response: "declined" });

  // Invitation notifications (test/invitation-notifications.test.ts) come too: only reminders count here.
  const reminders = (person: PersonWithDevice) => pushesTo(calendar, person).filter((p) => p.type === "reminder");
  at("2026-06-15T11:30:00Z");
  await expect.poll(() => reminders(bo).map((p) => p.title)).toEqual(["Planning"]);
  await quiet();
  expect(reminders(bo)).toHaveLength(1);
  expect(reminders(ana)).toEqual([]);
});

test("a repeating event reminds before each occurrence, at its moved time, and not for a cancelled one", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const event = await createEvent(ana.browser, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:15:00Z", rrule: "FREQ=DAILY;COUNT=4" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });
  // Tuesday's moves to 14:00; Wednesday's is cancelled.
  await ok(ana.browser, "PATCH", `/events/${event.id}?occurrence=2026-06-16T10:00:00Z&scope=this`, {
    start: "2026-06-16T14:00:00Z",
    end: "2026-06-16T14:15:00Z",
  });
  expect((await api(ana.browser, "DELETE", `/events/${event.id}?occurrence=2026-06-17T10:00:00Z&scope=this`)).status).toBe(204);

  for (const [time, count] of [
    ["2026-06-15T09:50:00Z", 1],
    ["2026-06-16T13:50:00Z", 2],
    ["2026-06-17T09:50:00Z", 2],
    ["2026-06-18T09:50:00Z", 3],
  ] as const) {
    at(time);
    await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(count);
    await quiet();
  }
  expect(pushesTo(calendar, ana)).toHaveLength(3);
  expect(pushesTo(calendar, ana).map((p) => [p.start, p.occurrence])).toEqual([
    ["2026-06-15T10:00:00.000Z", "2026-06-15T10:00:00.000Z"],
    ["2026-06-16T14:00:00.000Z", "2026-06-16T10:00:00.000Z"],
    ["2026-06-18T10:00:00.000Z", "2026-06-18T10:00:00.000Z"],
  ]);
});

test("an all-day event's reminder counts from midnight in the User's own zone", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  await ok(ana.browser, "PATCH", "/me", { timeZone: "Europe/Prague" });
  const event = await createEvent(ana.browser, { title: "Holiday", allDay: true, start: "2026-06-17", end: "2026-06-18" });
  // The day before at 18:00 in Prague: 6 hours before midnight there (22:00Z).
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [360] });

  at("2026-06-16T15:59:00Z");
  await quiet();
  expect(pushesTo(calendar, ana)).toEqual([]);
  at("2026-06-16T16:00:00Z");
  await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(1);
  expect(pushesTo(calendar, ana)[0]).toMatchObject({
    title: "Holiday",
    body: "Wed 17 Jun, all day",
    start: "2026-06-16T22:00:00.000Z",
    url: "https://calendar.hub.test/?view=day&date=2026-06-17",
  });
});

test("splitting a series at 'this and following' keeps everyone's reminders on both halves", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const [own] = (await ok(ana.browser, "GET", "/calendars")).calendars;
  await ok(ana.browser, "POST", `/calendars/${own.id}/shares`, { username: "bo", role: "editor" });
  const event = await createEvent(ana.browser, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:15:00Z", rrule: "FREQ=DAILY" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });
  await ok(bo.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [5] });

  const later = await ok(ana.browser, "PATCH", `/events/${event.id}?occurrence=2026-06-17T10:00:00Z&scope=following`, { title: "Standup (new room)" });
  expect(later.id).not.toBe(event.id);

  expect(await ok(ana.browser, "GET", `/events/${later.id}/reminders`)).toEqual({ reminders: [10], useDefault: false });
  expect(await ok(bo.browser, "GET", `/events/${later.id}/reminders`)).toEqual({ reminders: [5], useDefault: false });
  expect(await ok(ana.browser, "GET", `/events/${event.id}/reminders`)).toEqual({ reminders: [10], useDefault: false });

  at("2026-06-17T09:55:00Z");
  await expect.poll(() => pushesTo(calendar, bo).map((p) => p.title)).toEqual(["Standup (new room)"]);
});

test("a duplicate keeps the duplicating User's reminders only", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const bo = await signedInWithDevice(calendar, hub, "bo");
  const [own] = (await ok(ana.browser, "GET", "/calendars")).calendars;
  await ok(ana.browser, "POST", `/calendars/${own.id}/shares`, { username: "bo", role: "editor" });
  const event = await createEvent(ana.browser, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:15:00Z" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });
  await ok(bo.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [5] });

  const copy = await ok(bo.browser, "POST", `/events/${event.id}/duplicate`, {});

  expect(await ok(bo.browser, "GET", `/events/${copy.id}/reminders`)).toEqual({ reminders: [5], useDefault: false });
  expect(await ok(ana.browser, "GET", `/events/${copy.id}/reminders`)).toEqual({ reminders: [], useDefault: true });
});

test("reminders must be whole minutes, up to four weeks before, at most five", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const event = await createEvent(ana.browser, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:15:00Z" });
  for (const reminders of [undefined, "10", [-1], [1.5], [40321], [1, 2, 3, 4, 5, 6], ["10"]]) {
    const res = await api(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders });
    expect(res.status, JSON.stringify(reminders)).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_reminders" });
  }
  expect((await api(ana.browser, "PUT", `/calendars/${event.calendarId}/reminders`, { reminders: null })).status).toBe(400);
  expect((await api(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [40320] })).status).toBe(200);
  expect((await api(ana.browser, "GET", "/events/00000000-0000-4000-8000-000000000000/reminders")).status).toBe(404);
  expect((await api(ana.browser, "GET", "/calendars/nope/reminders")).status).toBe(404);
});

test("a device whose subscription has ended is forgotten", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  calendar.push.end(ana.device.endpoint);
  const event = await createEvent(ana.browser, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:15:00Z" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });

  at("2026-06-15T09:50:00Z");
  await expect.poll(async () => (await ok(ana.browser, "GET", "/devices")).devices).toEqual([]);
});

test("a User signed out everywhere gets no pushes", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const event = await createEvent(ana.browser, { start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:15:00Z" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });
  const signOut = await ana.browser.post(`${calendar.config.appUrl}/auth/sign-out`);
  expect(signOut.status).toBeLessThan(400);

  at("2026-06-15T09:50:00Z");
  await quiet();
  expect(pushesTo(calendar, ana)).toEqual([]);
});

test("Calendar asks the Hub daily whether it still accepts a User with devices, and keeps pushing while it does", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const event = await createEvent(ana.browser, { start: "2026-06-17T10:00:00Z", end: "2026-06-17T10:15:00Z" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });
  const refreshes = () => hub.tokenRequests.filter((r) => r.grant_type === "refresh_token").length;

  // Ana doesn't open Calendar for two days.
  at("2026-06-16T08:59:00Z");
  await quiet();
  expect(refreshes()).toBe(0);
  at("2026-06-16T09:00:00Z");
  await expect.poll(refreshes).toBe(1);
  at("2026-06-17T09:00:00Z");
  await expect.poll(refreshes).toBe(2);

  at("2026-06-17T09:50:00Z");
  await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(1);
  // The renewed session still works.
  expect((await api(ana.browser, "GET", "/me")).status).toBe(200);
});

test("once the Hub refuses the User (Restricted), pushes stop and their devices are removed", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const event = await createEvent(ana.browser, { start: "2026-06-17T10:00:00Z", end: "2026-06-17T10:15:00Z" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });
  const refreshes = () => hub.tokenRequests.filter((r) => r.grant_type === "refresh_token").length;

  // Restricted while Ana isn't using Calendar: the daily check finds out.
  hub.restrict(ana.sub);
  at("2026-06-16T09:00:00Z");
  await expect.poll(refreshes).toBe(1);
  at("2026-06-17T09:50:00Z");
  await quiet();
  expect(pushesTo(calendar, ana)).toEqual([]);
  expect(calendar.push.refused).toEqual([]);

  // Lifted again: Ana signs in, and finds no devices left.
  hub.unrestrict(ana.sub);
  const again = calendar.browser();
  await signIn(calendar, hub, again, "ana");
  expect((await ok(again, "GET", "/devices")).devices).toEqual([]);
});

test("a Restricted User's devices are removed when their next request is refused too", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  hub.restrict(ana.sub);
  at("2026-06-15T09:20:00Z"); // the access token has run out

  expect((await api(ana.browser, "GET", "/me")).status).toBe(401);

  hub.unrestrict(ana.sub);
  const again = calendar.browser();
  await signIn(calendar, hub, again, "ana");
  expect((await ok(again, "GET", "/devices")).devices).toEqual([]);
});

test("User Deletion erases the User's devices and reminders", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const event = await createEvent(ana.browser, { start: "2026-06-16T10:00:00Z", end: "2026-06-16T10:15:00Z" });
  await ok(ana.browser, "PUT", `/calendars/${event.calendarId}/reminders`, { reminders: [10] });

  hub.deleteUser(ana.sub);
  const res = await hub.sendNotice(calendar, { type: "user.deleted", subject: ana.sub });
  expect(res.status).toBeLessThan(300);

  hub.restoreUser(ana.sub, "ana");
  const again = calendar.browser();
  await signIn(calendar, hub, again, "ana");
  expect((await ok(again, "GET", "/devices")).devices).toEqual([]);
  const [fresh] = (await ok(again, "GET", "/calendars")).calendars;
  expect(await ok(again, "GET", `/calendars/${fresh.id}/reminders`)).toEqual({ reminders: [] });
  at("2026-06-16T09:50:00Z");
  await quiet();
  expect(calendar.push.received).toEqual([]);
});

test("a reminder's text gives the date and time the way the User's language writes them", async () => {
  // Accept-Language of the browser they signed in with.
  const ana = await signedInWithDevice(calendar, hub, "ana", { language: "de-DE,de;q=0.9,en;q=0.5" });
  const event = await createEvent(ana.browser, { title: "Zahnarzt", location: "Hauptstr. 4", start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z" });
  await ok(ana.browser, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });

  at("2026-06-15T09:50:00Z");

  await expect.poll(() => pushesTo(calendar, ana)).toHaveLength(1);
  expect(pushesTo(calendar, ana)[0]).toMatchObject({ title: "Zahnarzt", body: "Mo., 15. Juni, 10:00 – 10:30 · Hauptstr. 4" });
});

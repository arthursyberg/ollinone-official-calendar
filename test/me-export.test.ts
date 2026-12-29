import { afterEach, beforeEach, expect, test } from "vitest";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { api, createEvent, defaultCalendar, ok, signedIn } from "./harness/people.ts";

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

test("unauthenticated request to /api/me/export returns 401", async () => {
  const browser = calendar.browser();
  const res = await api(browser, "GET", "/me/export");
  expect(res.status).toBe(401);
  expect(JSON.parse(res.body)).toEqual({ error: "sign_in_required" });
});

test("export includes the user's own calendars, events, tasks, and settings", async () => {
  const ana = await signedIn(calendar, hub, "ana", { timeZone: "Europe/Prague" });
  const defCalId = await defaultCalendar(ana);
  const work = await ok(ana, "POST", "/calendars", { name: "Work", color: "#0b8043", description: "Day job" });

  await ok(ana, "PATCH", "/settings", { weekStart: 0, showWeekends: false, customDays: 5 });

  const oneOff = await createEvent(ana, {
    calendarId: work.id,
    title: "Planning",
    location: "Room 4",
    description: "Q3 roadmap",
  });
  const allDay = await createEvent(ana, {
    calendarId: defCalId,
    title: "Holiday",
    allDay: true,
    start: "2026-07-01",
    end: "2026-07-02",
  });
  const task = await ok(ana, "POST", "/tasks", {
    title: "Buy milk",
    notes: "2%",
    dueDate: "2026-06-20",
    dueTime: "10:00",
  });

  const res = await api(ana, "GET", "/me/export");
  expect(res.status).toBe(200);
  const exported = JSON.parse(res.body);

  expect(Date.parse(exported.exportedAt)).not.toBeNaN();
  expect(exported.user).toEqual({ sub: ana.sub, username: "ana", timeZone: "Europe/Prague" });
  expect(exported.settings).toMatchObject({ weekStart: 0, showWeekends: false, customDays: 5 });
  expect(exported.calendars.map((c: { id: string; name: string }) => ({ id: c.id, name: c.name }))).toEqual([
    { id: defCalId, name: "ana" },
    { id: work.id, name: "Work" },
  ]);
  expect(exported.events.map((e: { id: string }) => e.id).sort()).toEqual([oneOff.id, allDay.id].sort());
  const exportedAllDay = exported.events.find((e: { id: string }) => e.id === allDay.id);
  expect(exportedAllDay).toMatchObject({ id: allDay.id, allDay: true, start: "2026-07-01", end: "2026-07-02" });
  expect(exported.tasks).toEqual([task]);
});

test("export excludes other users' unshared calendars/events and does not leak freebusy or private events", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const ben = await signedIn(calendar, hub, "ben");

  const anaPrivateCal = await ok(ana, "POST", "/calendars", { name: "Secret Diary" });
  const anaBusyCal = await ok(ana, "POST", "/calendars", { name: "Availability" });
  const anaSharedCal = await ok(ana, "POST", "/calendars", { name: "Team" });

  await createEvent(ana, { calendarId: anaPrivateCal.id, title: "Diary Entry" });
  await createEvent(ana, { calendarId: anaBusyCal.id, title: "Busy Secret", location: "Secret Room" });
  const teamPublic = await createEvent(ana, { calendarId: anaSharedCal.id, title: "Team Standup", visibility: "default" });
  await createEvent(ana, { calendarId: anaSharedCal.id, title: "Private 1:1", visibility: "private", location: "HR" });
  await ok(ana, "POST", "/tasks", { title: "Ana's private task" });

  await ok(ana, "POST", `/calendars/${anaBusyCal.id}/shares`, { username: "ben", role: "freebusy" });
  await ok(ana, "POST", `/calendars/${anaSharedCal.id}/shares`, { username: "ben", role: "viewer" });

  const benOwnEvent = await createEvent(ben, { title: "Ben's Event" });
  const benTask = await ok(ben, "POST", "/tasks", { title: "Ben's Task" });

  const res = await api(ben, "GET", "/me/export");
  expect(res.status).toBe(200);
  const exported = JSON.parse(res.body);

  expect(exported.calendars.map((c: { id: string }) => c.id)).not.toContain(anaPrivateCal.id);
  expect(exported.calendars.map((c: { name: string }) => c.name).sort()).toEqual(["Availability", "Team", "ben"]);
  expect(exported.events.map((e: { id: string }) => e.id).sort()).toEqual([benOwnEvent.id, teamPublic.id].sort());
  expect(res.body).not.toContain("Diary Entry");
  expect(res.body).not.toContain("Busy Secret");
  expect(res.body).not.toContain("Secret Room");
  expect(res.body).not.toContain("Private 1:1");
  expect(res.body).not.toContain("Ana's private task");
  expect(exported.tasks).toEqual([benTask]);
});

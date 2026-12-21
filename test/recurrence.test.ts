import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { api, type Who } from "./harness/people.ts";

// Repeating events through the API: rules, expansion over a range in a
// zone, daylight saving, and edits of one, following or all occurrences.

let hub: StandInHub;
let calendar: RunningCalendar;
let ana: Browser;

beforeEach(async () => {
  hub = await startStandInHub();
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
  hub.addUser("ana");
  ana = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
});

type Json = Record<string, unknown> & { id: string };

async function create(event: Record<string, unknown>): Promise<Json> {
  const res = await api(ana, "POST", "/events", event);
  expect(res.status, res.body).toBe(201);
  return JSON.parse(res.body);
}

async function occurrences(start: string, end: string, timeZone = "UTC") {
  const res = await api(ana, "GET", `/occurrences?${new URLSearchParams({ start, end, timeZone })}`);
  expect(res.status, res.body).toBe(200);
  return JSON.parse(res.body).occurrences as (Record<string, unknown> & { start: string; end: string })[];
}

const starts = (list: { start: string }[]) => list.map((o) => o.start);

test("a weekly event repeats on its day, each occurrence naming its event and original start", async () => {
  const created = await create({
    title: "Standup",
    start: "2026-03-02T09:00:00Z", // a Monday
    end: "2026-03-02T09:15:00Z",
    timeZone: "UTC",
    rrule: "FREQ=WEEKLY",
  });
  expect(created.rrule).toBe("FREQ=WEEKLY");

  const found = await occurrences("2026-03-01T00:00:00Z", "2026-03-22T00:00:00Z");
  expect(found).toMatchObject([
    { eventId: created.id, title: "Standup", start: "2026-03-02T09:00:00.000Z", end: "2026-03-02T09:15:00.000Z", originalStart: "2026-03-02T09:00:00.000Z" },
    { eventId: created.id, start: "2026-03-09T09:00:00.000Z", originalStart: "2026-03-09T09:00:00.000Z" },
    { eventId: created.id, start: "2026-03-16T09:00:00.000Z", originalStart: "2026-03-16T09:00:00.000Z" },
  ]);
});

/** The starts of the occurrences of one new repeating event over a range. */
async function series(event: Record<string, unknown>, start: string, end: string, timeZone = "UTC") {
  await create({ title: "Repeat", ...event });
  return starts(await occurrences(start, end, timeZone));
}

const timed = (start: string, rrule: unknown, timeZone = "UTC", minutes = 30) => ({
  start,
  end: new Date(Date.parse(start) + minutes * 60_000).toISOString(),
  timeZone,
  rrule,
});

test("daily, every N days, until a date", async () => {
  expect(
    await series(timed("2026-05-01T08:00:00Z", "FREQ=DAILY;INTERVAL=3;UNTIL=20260510"), "2026-04-01T00:00:00Z", "2026-06-01T00:00:00Z"),
  ).toEqual(["2026-05-01T08:00:00.000Z", "2026-05-04T08:00:00.000Z", "2026-05-07T08:00:00.000Z", "2026-05-10T08:00:00.000Z"]);
});

test("weekly on chosen days, a number of times", async () => {
  // Starts on a Wednesday; Monday, Wednesday and Friday, five times in all.
  expect(
    await series(timed("2026-06-03T12:00:00Z", "FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=5"), "2026-06-01T00:00:00Z", "2026-07-01T00:00:00Z"),
  ).toEqual([
    "2026-06-03T12:00:00.000Z",
    "2026-06-05T12:00:00.000Z",
    "2026-06-08T12:00:00.000Z",
    "2026-06-10T12:00:00.000Z",
    "2026-06-12T12:00:00.000Z",
  ]);
});

test("every other week, counted from the start's week", async () => {
  expect(
    await series(timed("2026-06-02T12:00:00Z", "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH"), "2026-06-01T00:00:00Z", "2026-06-30T00:00:00Z"),
  ).toEqual(["2026-06-02T12:00:00.000Z", "2026-06-04T12:00:00.000Z", "2026-06-16T12:00:00.000Z", "2026-06-18T12:00:00.000Z"]);
});

test("monthly by date skips months without that date", async () => {
  expect(await series(timed("2026-01-31T10:00:00Z", "FREQ=MONTHLY"), "2026-01-01T00:00:00Z", "2026-06-01T00:00:00Z")).toEqual([
    "2026-01-31T10:00:00.000Z",
    "2026-03-31T10:00:00.000Z",
    "2026-05-31T10:00:00.000Z",
  ]);
});

test("monthly by weekday: the second Tuesday", async () => {
  expect(await series(timed("2026-01-13T10:00:00Z", "FREQ=MONTHLY;BYDAY=2TU"), "2026-01-01T00:00:00Z", "2026-04-01T00:00:00Z")).toEqual([
    "2026-01-13T10:00:00.000Z",
    "2026-02-10T10:00:00.000Z",
    "2026-03-10T10:00:00.000Z",
  ]);
});

test("monthly on the last Friday", async () => {
  expect(await series(timed("2026-01-30T10:00:00Z", "FREQ=MONTHLY;BYDAY=-1FR"), "2026-01-01T00:00:00Z", "2026-04-01T00:00:00Z")).toEqual([
    "2026-01-30T10:00:00.000Z",
    "2026-02-27T10:00:00.000Z",
    "2026-03-27T10:00:00.000Z",
  ]);
});

test("yearly, and a February 29 only in leap years", async () => {
  expect(await series(timed("2024-02-29T10:00:00Z", "FREQ=YEARLY"), "2024-01-01T00:00:00Z", "2025-03-25T00:00:00Z")).toEqual([
    "2024-02-29T10:00:00.000Z",
  ]);
  expect(await occurrences("2025-01-01T00:00:00Z", "2026-01-01T00:00:00Z")).toEqual([]);
  expect(starts(await occurrences("2028-01-01T00:00:00Z", "2029-01-01T00:00:00Z"))).toEqual(["2028-02-29T10:00:00.000Z"]);
});

test("a custom RRULE: the last weekday of each month", async () => {
  expect(
    await series(
      timed("2026-01-30T16:00:00Z", "RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"),
      "2026-01-01T00:00:00Z",
      "2026-06-01T00:00:00Z",
    ),
  ).toEqual(["2026-01-30T16:00:00.000Z", "2026-02-27T16:00:00.000Z", "2026-03-31T16:00:00.000Z", "2026-04-30T16:00:00.000Z", "2026-05-29T16:00:00.000Z"]);
  const [event] = await occurrences("2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z");
  const read = await api(ana, "GET", `/events/${event!.eventId}`);
  expect(JSON.parse(read.body).rrule).toBe("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1");
});

test("rules Calendar can't follow are refused", async () => {
  for (const rrule of ["FREQ=HOURLY", "FREQ=WEEKLY;COUNT=3;UNTIL=20270101", "FREQ=DAILY;BYHOUR=9", "nonsense", "FREQ=WEEKLY;BYDAY=2MO", "", 5]) {
    const res = await api(ana, "POST", "/events", timed("2026-01-01T10:00:00Z", rrule));
    expect(res.status, String(rrule)).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_event" });
  }
});

test("a weekly 9 AM meeting stays at 9 AM in New York across both daylight-saving changes", async () => {
  // DST begins on 8 March 2026 and ends on 1 November 2026 in New York.
  const meeting = timed("2026-03-02T09:00:00-05:00", "FREQ=WEEKLY", "America/New_York", 60);
  expect(await series(meeting, "2026-03-01T00:00:00Z", "2026-03-17T00:00:00Z")).toEqual([
    "2026-03-02T14:00:00.000Z",
    "2026-03-09T13:00:00.000Z",
    "2026-03-16T13:00:00.000Z",
  ]);
  const autumn = await occurrences("2026-10-25T00:00:00Z", "2026-11-10T00:00:00Z", "America/New_York");
  expect(autumn.map((o) => [o.start, o.end])).toEqual([
    ["2026-10-26T13:00:00.000Z", "2026-10-26T14:00:00.000Z"],
    ["2026-11-02T14:00:00.000Z", "2026-11-02T15:00:00.000Z"],
    ["2026-11-09T14:00:00.000Z", "2026-11-09T15:00:00.000Z"],
  ]);
});

test("a daily 02:30 that daylight saving skips happens at 03:30, and one it repeats happens the first time", async () => {
  const nightly = timed("2026-03-06T02:30:00-05:00", "FREQ=DAILY;COUNT=4", "America/New_York");
  expect(await series(nightly, "2026-03-01T00:00:00Z", "2026-03-31T00:00:00Z")).toEqual([
    "2026-03-06T07:30:00.000Z",
    "2026-03-07T07:30:00.000Z",
    "2026-03-08T07:30:00.000Z", // 03:30 EDT: 02:30 doesn't exist that night
    "2026-03-09T06:30:00.000Z",
  ]);
  await create({ title: "Late", ...timed("2026-10-31T01:30:00-04:00", "FREQ=DAILY;COUNT=3", "America/New_York") });
  const late = (await occurrences("2026-10-30T00:00:00Z", "2026-11-05T00:00:00Z")).filter((o) => o.title === "Late");
  expect(starts(late)).toEqual([
    "2026-10-31T05:30:00.000Z",
    "2026-11-01T05:30:00.000Z", // 01:30 EDT, the first of the two
    "2026-11-02T06:30:00.000Z",
  ]);
});

test("a repeating event in Prague keeps Prague's local time whatever zone the range is viewed in", async () => {
  // Europe moves its clocks on 29 March 2026.
  const event = timed("2026-03-27T18:00:00+01:00", "FREQ=DAILY;COUNT=4", "Europe/Prague");
  expect(await series(event, "2026-03-26T00:00:00-07:00", "2026-04-02T00:00:00-07:00", "America/Los_Angeles")).toEqual([
    "2026-03-27T17:00:00.000Z",
    "2026-03-28T17:00:00.000Z",
    "2026-03-29T16:00:00.000Z",
    "2026-03-30T16:00:00.000Z",
  ]);
});

test("a yearly all-day event covers its date in the viewer's zone", async () => {
  const birthday = await create({ title: "Birthday", allDay: true, start: "2026-07-04", end: "2026-07-05", timeZone: "UTC", rrule: "FREQ=YEARLY" });
  // 4 July 2027 in Tokyo.
  expect(await occurrences("2027-07-03T15:00:00Z", "2027-07-04T15:00:00Z", "Asia/Tokyo")).toMatchObject([
    { eventId: birthday.id, allDay: true, start: "2027-07-04", end: "2027-07-05", originalStart: "2027-07-04T00:00:00.000Z" },
  ]);
  // The 3rd and the 5th in Chicago miss it.
  expect(await occurrences("2027-07-03T05:00:00Z", "2027-07-04T05:00:00Z", "America/Chicago")).toEqual([]);
  expect(await occurrences("2027-07-05T05:00:00Z", "2027-07-06T05:00:00Z", "America/Chicago")).toEqual([]);
});

// Editing and deleting occurrences.

/** A daily 10:00 UTC stand-up for five days from Monday 1 June 2026. */
async function standup(rrule = "FREQ=DAILY;COUNT=5") {
  return create({ title: "Standup", location: "Room 1", ...timed("2026-06-01T10:00:00Z", rrule) });
}
const JUNE = ["2026-06-01T00:00:00Z", "2026-07-01T00:00:00Z"] as const;
const day = (n: number) => `2026-06-0${n}T10:00:00.000Z`;

function at(id: string, occurrence: string, scope?: string) {
  return `/events/${id}?${new URLSearchParams(scope ? { occurrence, scope } : { occurrence })}`;
}

test("deleting one occurrence leaves the rest", async () => {
  const event = await standup();

  const res = await api(ana, "DELETE", at(event.id, day(3), "this"));
  expect(res.status).toBe(204);

  expect(starts(await occurrences(...JUNE))).toEqual([day(1), day(2), day(4), day(5)]);
  expect((await api(ana, "GET", at(event.id, day(3)))).status).toBe(404);
  expect((await api(ana, "GET", at(event.id, day(4)))).status).toBe(200);
});

test("changing one occurrence changes only it, and later changes to the series show through the rest of it", async () => {
  const event = await standup();

  const res = await api(ana, "PATCH", at(event.id, day(2), "this"), {
    title: "Demo",
    start: "2026-06-02T15:00:00Z",
    end: "2026-06-02T16:00:00Z",
  });
  expect(res.status, res.body).toBe(200);
  expect(JSON.parse(res.body)).toMatchObject({ id: event.id, title: "Demo", start: "2026-06-02T15:00:00.000Z", originalStart: day(2), rrule: "FREQ=DAILY;COUNT=5" });

  const found = await occurrences(...JUNE);
  expect(found.map((o) => [o.title, o.start, o.originalStart])).toEqual([
    ["Standup", day(1), day(1)],
    ["Demo", "2026-06-02T15:00:00.000Z", day(2)],
    ["Standup", day(3), day(3)],
    ["Standup", day(4), day(4)],
    ["Standup", day(5), day(5)],
  ]);
  const read = await api(ana, "GET", at(event.id, day(2)));
  expect(JSON.parse(read.body)).toMatchObject({ title: "Demo", location: "Room 1", start: "2026-06-02T15:00:00.000Z", end: "2026-06-02T16:00:00.000Z" });

  // The whole series moves to Room 2; the changed occurrence keeps its title and time.
  await api(ana, "PATCH", `/events/${event.id}`, { location: "Room 2" });
  expect(await occurrences(...JUNE)).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Demo", location: "Room 2", start: "2026-06-02T15:00:00.000Z" })]));
});

test("an occurrence moved out of the range is gone from it, and one moved into it shows", async () => {
  const event = await standup();
  await api(ana, "PATCH", at(event.id, day(5), "this"), { start: "2026-07-10T10:00:00Z", end: "2026-07-10T10:30:00Z" });

  expect(starts(await occurrences(...JUNE))).toEqual([day(1), day(2), day(3), day(4)]);
  expect(await occurrences("2026-07-10T00:00:00Z", "2026-07-11T00:00:00Z")).toMatchObject([{ eventId: event.id, originalStart: day(5) }]);
});

test("changing this and the following occurrences splits the series in two", async () => {
  const event = await standup();

  const res = await api(ana, "PATCH", at(event.id, day(4), "following"), { title: "Sync", start: "2026-06-04T11:00:00Z", end: "2026-06-04T11:30:00Z" });
  expect(res.status, res.body).toBe(200);
  const after = JSON.parse(res.body);
  expect(after).toMatchObject({ title: "Sync", start: "2026-06-04T11:00:00.000Z", rrule: "FREQ=DAILY;COUNT=2" });
  expect(after.id).not.toBe(event.id);

  const found = await occurrences(...JUNE);
  expect(found.map((o) => [o.eventId, o.title, o.start])).toEqual([
    [event.id, "Standup", day(1)],
    [event.id, "Standup", day(2)],
    [event.id, "Standup", day(3)],
    [after.id, "Sync", "2026-06-04T11:00:00.000Z"],
    [after.id, "Sync", "2026-06-05T11:00:00.000Z"],
  ]);
});

test("this and following of a never-ending series: the old one ends, the new one goes on", async () => {
  const event = await standup("FREQ=WEEKLY;BYDAY=MO,WE");
  const res = await api(ana, "PATCH", at(event.id, "2026-06-10T10:00:00.000Z", "following"), { location: "Room 9" });
  const after = JSON.parse(res.body);

  const found = await occurrences(...JUNE);
  expect(found.map((o) => [o.start.slice(0, 10), o.location])).toEqual([
    ["2026-06-01", "Room 1"],
    ["2026-06-03", "Room 1"],
    ["2026-06-08", "Room 1"],
    ["2026-06-10", "Room 9"],
    ["2026-06-15", "Room 9"],
    ["2026-06-17", "Room 9"],
    ["2026-06-22", "Room 9"],
    ["2026-06-24", "Room 9"],
    ["2026-06-29", "Room 9"],
  ]);
  expect(after.rrule).toBe("FREQ=WEEKLY;BYDAY=MO,WE");
});

test("this and following keeps the changed occurrences after the split", async () => {
  const event = await standup();
  await api(ana, "PATCH", at(event.id, day(5), "this"), { title: "Retro" });
  await api(ana, "DELETE", at(event.id, day(4), "this"));

  // The series' own rule, sent back as a form does, keeps the rule.
  await api(ana, "PATCH", at(event.id, day(3), "following"), { location: "Room 3", rrule: "FREQ=DAILY;COUNT=5" });

  const found = await occurrences(...JUNE);
  expect(found.map((o) => [o.title, o.start, o.location])).toEqual([
    ["Standup", day(1), "Room 1"],
    ["Standup", day(2), "Room 1"],
    ["Standup", day(3), "Room 3"],
    ["Retro", day(5), "Room 3"],
  ]);
});

test("this and following from the first occurrence changes the whole series", async () => {
  const event = await standup();
  const res = await api(ana, "PATCH", at(event.id, day(1), "following"), { title: "All of it" });
  expect(JSON.parse(res.body).id).toBe(event.id);
  expect((await occurrences(...JUNE)).map((o) => o.title)).toEqual(Array(5).fill("All of it"));
});

test("deleting this and the following occurrences ends the series before it", async () => {
  const event = await standup("FREQ=DAILY");
  expect((await api(ana, "DELETE", at(event.id, day(3), "following"))).status).toBe(204);
  expect(starts(await occurrences(...JUNE))).toEqual([day(1), day(2)]);

  // From the first occurrence, the whole event goes.
  expect((await api(ana, "DELETE", at(event.id, day(1), "following"))).status).toBe(204);
  expect((await api(ana, "GET", `/events/${event.id}`)).status).toBe(404);
});

test("deleting all occurrences deletes the event", async () => {
  const event = await standup();
  expect((await api(ana, "DELETE", at(event.id, day(4), "all"))).status).toBe(204);
  expect(await occurrences(...JUNE)).toEqual([]);
});

test("moving all occurrences from one of them moves every one by as much, keeping changed ones", async () => {
  const event = await standup();
  await api(ana, "PATCH", at(event.id, day(2), "this"), { title: "Demo" });
  await api(ana, "DELETE", at(event.id, day(4), "this"));

  // From Wednesday's: 10:00–10:30 becomes 09:00–10:00.
  const res = await api(ana, "PATCH", at(event.id, day(3), "all"), { start: "2026-06-03T09:00:00Z", end: "2026-06-03T10:00:00Z", title: "Standup" });
  expect(res.status, res.body).toBe(200);
  expect(JSON.parse(res.body)).toMatchObject({ id: event.id, start: "2026-06-01T09:00:00.000Z", end: "2026-06-01T10:00:00.000Z" });

  const found = await occurrences(...JUNE);
  expect(found.map((o) => [o.title, o.start, o.end])).toEqual([
    ["Standup", "2026-06-01T09:00:00.000Z", "2026-06-01T10:00:00.000Z"],
    ["Demo", "2026-06-02T09:00:00.000Z", "2026-06-02T10:00:00.000Z"],
    ["Standup", "2026-06-03T09:00:00.000Z", "2026-06-03T10:00:00.000Z"],
    ["Standup", "2026-06-05T09:00:00.000Z", "2026-06-05T10:00:00.000Z"],
  ]);
});

test("moving all of a weekly series to another day moves its weekdays", async () => {
  const event = await create({ title: "Gym", ...timed("2026-06-01T18:00:00+02:00", "FREQ=WEEKLY;BYDAY=MO,WE", "Europe/Prague") });

  // Wednesday's occurrence to Thursday, an hour later.
  const res = await api(ana, "PATCH", at(event.id, "2026-06-03T16:00:00.000Z", "all"), { start: "2026-06-04T19:00:00+02:00", end: "2026-06-04T19:30:00+02:00" });
  expect(JSON.parse(res.body)).toMatchObject({ rrule: "FREQ=WEEKLY;BYDAY=TU,TH", start: "2026-06-02T17:00:00.000Z" });
  expect(starts(await occurrences("2026-06-01T00:00:00Z", "2026-06-08T00:00:00Z"))).toEqual(["2026-06-02T17:00:00.000Z", "2026-06-04T17:00:00.000Z"]);
});

test("moving all occurrences keeps their local time across daylight saving", async () => {
  // Weekly on Mondays at 09:00 New York from 2 March; DST begins 8 March.
  const event = await create({ title: "Review", ...timed("2026-03-02T09:00:00-05:00", "FREQ=WEEKLY", "America/New_York") });
  // From the 9 March one (EDT), everything to 10:00 local.
  await api(ana, "PATCH", at(event.id, "2026-03-09T13:00:00.000Z", "all"), { start: "2026-03-09T10:00:00-04:00", end: "2026-03-09T10:30:00-04:00" });
  expect(starts(await occurrences("2026-03-01T00:00:00Z", "2026-03-17T00:00:00Z"))).toEqual([
    "2026-03-02T15:00:00.000Z",
    "2026-03-09T14:00:00.000Z",
    "2026-03-16T14:00:00.000Z",
  ]);
});

test("changing the rule of all occurrences drops changes to single ones", async () => {
  const event = await standup();
  await api(ana, "DELETE", at(event.id, day(2), "this"));
  await api(ana, "PATCH", at(event.id, day(1), "all"), { rrule: "FREQ=DAILY;COUNT=3" });
  expect(starts(await occurrences(...JUNE))).toEqual([day(1), day(2), day(3)]);
});

test("a repeating event becomes a one-off, and a one-off starts repeating", async () => {
  const event = await standup();
  const once = await api(ana, "PATCH", `/events/${event.id}`, { rrule: null });
  expect(JSON.parse(once.body).rrule).toBeNull();
  expect(starts(await occurrences(...JUNE))).toEqual([day(1)]);
  expect((await occurrences(...JUNE))[0]).not.toHaveProperty("originalStart");

  await api(ana, "PATCH", `/events/${event.id}`, { rrule: "FREQ=DAILY;COUNT=2" });
  expect(starts(await occurrences(...JUNE))).toEqual([day(1), day(2)]);
});

test("one occurrence can't take its own rule, and edits need a scope and an occurrence the series has", async () => {
  const event = await standup();
  const ruled = await api(ana, "PATCH", at(event.id, day(2), "this"), { rrule: "FREQ=WEEKLY" });
  expect(ruled.status).toBe(400);

  for (const scope of [undefined, "some"]) {
    const res = await api(ana, "PATCH", at(event.id, day(2), scope), { title: "x" });
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_scope" });
    expect((await api(ana, "DELETE", at(event.id, day(2), scope))).status).toBe(400);
  }
  expect((await api(ana, "PATCH", `/events/${event.id}?scope=all`, { title: "x" })).status).toBe(400);
  for (const occurrence of ["2026-06-02T11:00:00.000Z", "2026-06-06T10:00:00.000Z", "yesterday"]) {
    expect((await api(ana, "PATCH", at(event.id, occurrence, "this"), { title: "x" })).status).toBe(404);
    expect((await api(ana, "DELETE", at(event.id, occurrence, "all"))).status).toBe(404);
    expect((await api(ana, "GET", at(event.id, occurrence))).status).toBe(404);
  }
  const ending = await api(ana, "PATCH", at(event.id, day(2), "this"), { end: "2026-06-02T09:00:00Z" });
  expect(ending.status).toBe(400);
  expect(starts(await occurrences(...JUNE))).toEqual([day(1), day(2), day(3), day(4), day(5)]);
});

test("a viewer sees a private occurrence only as busy, a free/busy recipient sees bare busy blocks, and neither may edit", async () => {
  const event = await standup();
  await api(ana, "PATCH", at(event.id, day(2), "this"), { visibility: "private", title: "Doctor" });
  const [own] = JSON.parse((await api(ana, "GET", "/calendars")).body).calendars;
  const as = async (username: string, role: string) => {
    hub.addUser(username);
    const browser = calendar.browser();
    await signIn(calendar, hub, browser, username);
    const res = await api(ana, "POST", `/calendars/${own.id}/shares`, { username, role });
    expect(res.status).toBe(200);
    return browser;
  };
  const bo = await as("bo", "viewer");
  const cy = await as("cy", "freebusy");
  const list = async (who: Who) => JSON.parse((await api(who, "GET", `/occurrences?${new URLSearchParams({ start: JUNE[0], end: JUNE[1], timeZone: "UTC" })}`)).body).occurrences;

  const viewed = await list(bo);
  expect(viewed.map((o: Record<string, unknown>) => [o.title, o.busyOnly ?? false])).toEqual([
    ["Standup", false],
    ["", true],
    ["Standup", false],
    ["Standup", false],
    ["Standup", false],
  ]);
  expect(viewed[1]).not.toHaveProperty("originalStart");
  expect((await api(bo, "GET", at(event.id, day(2)))).status).toBe(404);
  expect((await api(bo, "GET", at(event.id, day(3)))).status).toBe(200);
  expect((await api(bo, "DELETE", at(event.id, day(3), "this"))).status).toBe(403);

  const blocks = await list(cy);
  expect(blocks).toHaveLength(5);
  for (const block of blocks) expect(block).toMatchObject({ eventId: "", title: "", busyOnly: true });
  for (const block of blocks) expect(block).not.toHaveProperty("originalStart");
  expect((await api(cy, "PATCH", at(event.id, day(3), "all"), { title: "x" })).status).toBe(404);
});

test("one occurrence of an all-day series is named by its date", async () => {
  const event = await create({ title: "Bins", allDay: true, start: "2026-06-01", end: "2026-06-02", timeZone: "UTC", rrule: "FREQ=WEEKLY" });
  expect((await api(ana, "DELETE", at(event.id, "2026-06-08", "this"))).status).toBe(204);
  const moved = await api(ana, "PATCH", at(event.id, "2026-06-15T00:00:00.000Z", "this"), { start: "2026-06-16", end: "2026-06-17" });
  expect(JSON.parse(moved.body)).toMatchObject({ start: "2026-06-16", end: "2026-06-17", originalStart: "2026-06-15T00:00:00.000Z" });
  expect(starts(await occurrences(...JUNE))).toEqual(["2026-06-01", "2026-06-16", "2026-06-22", "2026-06-29"]);
});

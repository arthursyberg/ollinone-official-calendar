import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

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

function api(method: string, path: string, body?: unknown) {
  return ana.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

type Json = Record<string, unknown> & { id: string };

async function create(event: Record<string, unknown>): Promise<Json> {
  const res = await api("POST", "/events", event);
  expect(res.status, res.body).toBe(201);
  return JSON.parse(res.body);
}

async function occurrences(start: string, end: string, timeZone = "UTC") {
  const res = await api("GET", `/occurrences?${new URLSearchParams({ start, end, timeZone })}`);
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
  const read = await api("GET", `/events/${event!.eventId}`);
  expect(JSON.parse(read.body).rrule).toBe("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1");
});

test("rules Calendar can't follow are refused", async () => {
  for (const rrule of ["FREQ=HOURLY", "FREQ=WEEKLY;COUNT=3;UNTIL=20270101", "FREQ=DAILY;BYHOUR=9", "nonsense", "FREQ=WEEKLY;BYDAY=2MO", "", 5]) {
    const res = await api("POST", "/events", timed("2026-01-01T10:00:00Z", rrule));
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

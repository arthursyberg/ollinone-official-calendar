import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// All-day and multi-day events through the API. An all-day event spans
// whole dates in whatever zone it is viewed in.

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

async function create(event: Record<string, unknown>) {
  const res = await api("POST", "/events", event);
  expect(res.status, res.body).toBe(201);
  return JSON.parse(res.body) as Record<string, unknown> & { id: string };
}

async function occurrences(range: Record<string, string>) {
  const res = await api("GET", `/occurrences?${new URLSearchParams(range)}`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body).occurrences as Record<string, unknown>[];
}

const holidays = {
  title: "Christmas",
  allDay: true,
  // Three days: the 24th, 25th and 26th (the end date is exclusive).
  start: "2026-12-24",
  end: "2026-12-27",
  timeZone: "Europe/Prague",
};

test("an all-day event spans whole dates, the end date not included", async () => {
  const created = await create(holidays);

  expect(created).toMatchObject({ allDay: true, start: "2026-12-24", end: "2026-12-27", timeZone: "Europe/Prague" });
  const read = await api("GET", `/events/${created.id}`);
  expect(JSON.parse(read.body)).toMatchObject({ allDay: true, start: "2026-12-24", end: "2026-12-27" });
});

test("an all-day event covers its dates in the zone it is viewed in", async () => {
  await create(holidays);
  const inLosAngeles = { start: "2026-12-21T00:00:00-08:00", end: "2026-12-28T00:00:00-08:00", timeZone: "America/Los_Angeles" };

  expect(await occurrences(inLosAngeles)).toMatchObject([
    { title: "Christmas", allDay: true, start: "2026-12-24", end: "2026-12-27", timeZone: "Europe/Prague" },
  ]);

  // The 23rd in Los Angeles runs to 08:00 UTC on the 24th, yet holds none of it.
  const the23rdInLosAngeles = { start: "2026-12-23T00:00:00-08:00", end: "2026-12-24T00:00:00-08:00", timeZone: "America/Los_Angeles" };
  expect(await occurrences(the23rdInLosAngeles)).toEqual([]);
  // The same instants seen from UTC do reach into the 24th.
  expect(await occurrences({ ...the23rdInLosAngeles, timeZone: "UTC" })).toHaveLength(1);
  // And the 27th is free everywhere.
  const the27thInTokyo = { start: "2026-12-27T00:00:00+09:00", end: "2026-12-28T00:00:00+09:00", timeZone: "Asia/Tokyo" };
  expect(await occurrences(the27thInTokyo)).toEqual([]);
});

test("all-day events come before timed events that start the same day", async () => {
  await create({ title: "Breakfast", start: "2026-12-24T08:00:00Z", end: "2026-12-24T09:00:00Z", timeZone: "UTC" });
  await create(holidays);

  const found = await occurrences({ start: "2026-12-24T00:00:00Z", end: "2026-12-25T00:00:00Z", timeZone: "UTC" });

  expect(found.map((o) => o.title)).toEqual(["Christmas", "Breakfast"]);
  expect(found[1]).toMatchObject({ allDay: false, start: "2026-12-24T08:00:00.000Z" });
});

test("all-day events need dates and timed events need instants", async () => {
  const invalid = [
    { ...holidays, start: "2026-12-24T00:00:00Z" },
    { ...holidays, end: "2026-12-24" },
    { ...holidays, end: "2026-12-20" },
    { ...holidays, start: "2026-02-30" },
    { ...holidays, allDay: "yes" },
    { ...holidays, allDay: false },
    { ...holidays, allDay: undefined },
  ];
  for (const body of invalid) {
    const res = await api("POST", "/events", body);
    expect(res.status, JSON.stringify(body)).toBe(400);
  }
});

test("an event switches between all-day and timed when given matching times", async () => {
  const created = await create(holidays);

  const halfway = await api("PATCH", `/events/${created.id}`, { allDay: false });
  expect(halfway.status).toBe(400);
  const datesOnTimed = await api("PATCH", `/events/${created.id}`, { start: "2026-12-24T10:00:00Z" });
  expect(datesOnTimed.status).toBe(400);

  const timed = await api("PATCH", `/events/${created.id}`, {
    allDay: false,
    start: "2026-12-24T10:00:00+01:00",
    end: "2026-12-24T11:00:00+01:00",
  });
  expect(JSON.parse(timed.body)).toMatchObject({ allDay: false, start: "2026-12-24T09:00:00.000Z", end: "2026-12-24T10:00:00.000Z" });

  const back = await api("PATCH", `/events/${created.id}`, { allDay: true, start: "2026-12-31", end: "2027-01-01" });
  expect(JSON.parse(back.body)).toMatchObject({ allDay: true, start: "2026-12-31", end: "2027-01-01" });

  const later = await api("PATCH", `/events/${created.id}`, { end: "2027-01-02" });
  expect(JSON.parse(later.body)).toMatchObject({ allDay: true, start: "2026-12-31", end: "2027-01-02" });
});

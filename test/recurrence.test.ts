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

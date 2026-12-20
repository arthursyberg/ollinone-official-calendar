import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Direct editing in a real browser: drag to move and resize, duplicate,
// move to another calendar, undo.
//
// Determinism: pointer gestures go through `drag`, which grabs a point
// inside the visible event and moves in small steps; results are awaited
// through the API (`expect.poll`), never with fixed sleeps.

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let ana: Browser;
let page: Page;

const ZONE = "Europe/Prague"; // UTC+2 in June

beforeAll(async () => {
  chromium = await launchChromium();
});

afterAll(async () => {
  await chromium?.close();
});

beforeEach(async () => {
  hub = await startStandInHub();
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
  hub.addUser("ana");
  ana = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
  ({ page } = await openPage(chromium, calendar, { signedIn: ana, timezoneId: ZONE }));
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

interface EventJson {
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  location: string;
}

async function api(method: string, path: string, body?: unknown) {
  return ana.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function createEvent(event: Record<string, unknown>): Promise<EventJson> {
  const res = await api("POST", "/events", { timeZone: ZONE, ...event });
  expect(res.status).toBe(201);
  return JSON.parse(res.body);
}

async function readEvent(id: string): Promise<EventJson | null> {
  const res = await api("GET", `/events/${id}`);
  return res.status === 200 ? JSON.parse(res.body) : null;
}

/** The week's events, by title. */
async function week(): Promise<EventJson[]> {
  const range = new URLSearchParams({ start: "2026-06-15T00:00:00+02:00", end: "2026-06-22T00:00:00+02:00", timeZone: ZONE });
  const res = await api("GET", `/occurrences?${range}`);
  const occurrences = JSON.parse(res.body).occurrences as (EventJson & { eventId: string })[];
  return occurrences.map(({ eventId, ...o }) => ({ ...o, id: eventId })).sort((a, b) => a.title.localeCompare(b.title));
}

async function openWeek() {
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();
}

function day(date: string): Locator {
  return page.locator(`[data-date="${date}"]`);
}

function eventBlock(title: string): Locator {
  return page.getByRole("button", { name: new RegExp(`^${title},`) });
}

/** The y of a local time ("14:30") in a day column, as the page is scrolled now. */
async function yAt(date: string, time: string): Promise<number> {
  const box = (await day(date).boundingBox())!;
  const [h, m] = time.split(":").map(Number);
  return box.y + (box.height * (h! * 60 + m!)) / (24 * 60);
}

async function centerX(date: string): Promise<number> {
  const box = (await day(date).boundingBox())!;
  return box.x + box.width / 2;
}

/** Presses at `from`, moves to `to` in small steps, releases. */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

/** Grabs an event a little below its top edge and drags it so that point lands on `date` at `time` plus the same offset. */
async function dragEvent(title: string, grabbedAt: { date: string; time: string }, to: { date: string; time: string }) {
  await eventBlock(title).scrollIntoViewIfNeeded();
  const offset = 6;
  await drag(
    { x: await centerX(grabbedAt.date), y: (await yAt(grabbedAt.date, grabbedAt.time)) + offset },
    { x: await centerX(to.date), y: (await yAt(to.date, to.time)) + offset },
  );
}

test("dragging an event in the week view moves it to another day and time, keeping its length", async () => {
  const { id } = await createEvent({ title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:30:00+02:00" });
  await openWeek();
  await eventBlock("Review").waitFor();

  await dragEvent("Review", { date: "2026-06-16", time: "10:00" }, { date: "2026-06-18", time: "13:15" });

  await expect.poll(async () => (await readEvent(id))?.start).toBe("2026-06-18T11:15:00.000Z");
  expect(await readEvent(id)).toMatchObject({ end: "2026-06-18T12:45:00.000Z" });
  const block = (await eventBlock("Review").boundingBox())!;
  const thursday = (await day("2026-06-18").boundingBox())!;
  expect(block.x).toBeGreaterThanOrEqual(thursday.x - 1);
  expect(block.x + block.width).toBeLessThanOrEqual(thursday.x + thursday.width + 1);
  // A drag doesn't also open the event.
  expect(await page.getByRole("dialog").count()).toBe(0);
});

/** Drags an event's bottom edge to a time on its day. */
async function dragBottomEdge(title: string, to: { date: string; time: string }) {
  await eventBlock(title).scrollIntoViewIfNeeded();
  const block = (await eventBlock(title).boundingBox())!;
  const x = block.x + block.width / 2;
  await drag({ x, y: block.y + block.height - 2 }, { x, y: (await yAt(to.date, to.time)) - 2 });
}

test("dragging an event's bottom edge in the week view changes when it ends", async () => {
  const { id } = await createEvent({ title: "Workshop", start: "2026-06-17T09:00:00+02:00", end: "2026-06-17T10:00:00+02:00" });
  await openWeek();
  await eventBlock("Workshop").waitFor();

  await dragBottomEdge("Workshop", { date: "2026-06-17", time: "11:30" });

  await expect.poll(async () => (await readEvent(id))?.end).toBe("2026-06-17T09:30:00.000Z");
  expect(await readEvent(id)).toMatchObject({ start: "2026-06-17T07:00:00.000Z" });
});

test("an event can't be resized to end before it starts: it keeps 15 minutes", async () => {
  const { id } = await createEvent({ title: "Workshop", start: "2026-06-17T09:00:00+02:00", end: "2026-06-17T10:00:00+02:00" });
  await openWeek();
  await eventBlock("Workshop").waitFor();

  await dragBottomEdge("Workshop", { date: "2026-06-17", time: "08:00" });

  await expect.poll(async () => (await readEvent(id))?.end).toBe("2026-06-17T07:15:00.000Z");
  expect(await readEvent(id)).toMatchObject({ start: "2026-06-17T07:00:00.000Z" });
});

test("clicking an event still opens it", async () => {
  await createEvent({ title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00" });
  await openWeek();

  await eventBlock("Review").click();

  await page.getByRole("dialog", { name: "Edit event" }).waitFor();
});

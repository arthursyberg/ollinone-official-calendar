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
// through the API (`eventually`), never with fixed sleeps. Timeouts are
// generous because these run beside other browser tests on a busy machine:
// `expect.poll`'s own 1 s default fails there.

/** Polls until the expectation holds, for up to 15 s. */
function eventually<T>(fn: () => T | Promise<T>) {
  return expect.poll(fn, { timeout: 15_000, interval: 50 });
}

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
  // The views show the User's zone; here it matches the browser's.
  await ana.json("PATCH", `${calendar.config.appUrl}/api/me`, { timeZone: ZONE });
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

  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-18T11:15:00.000Z");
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

  await eventually(async () => (await readEvent(id))?.end).toBe("2026-06-17T09:30:00.000Z");
  expect(await readEvent(id)).toMatchObject({ start: "2026-06-17T07:00:00.000Z" });
});

test("an event can't be resized to end before it starts: it keeps 15 minutes", async () => {
  const { id } = await createEvent({ title: "Workshop", start: "2026-06-17T09:00:00+02:00", end: "2026-06-17T10:00:00+02:00" });
  await openWeek();
  await eventBlock("Workshop").waitFor();

  await dragBottomEdge("Workshop", { date: "2026-06-17", time: "08:00" });

  await eventually(async () => (await readEvent(id))?.end).toBe("2026-06-17T07:15:00.000Z");
  expect(await readEvent(id)).toMatchObject({ start: "2026-06-17T07:00:00.000Z" });
});

test("in the day view, dragging moves an event to another time and its edge resizes it", async () => {
  const { id } = await createEvent({ title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00" });
  await page.goto(`${calendar.config.appUrl}/?view=day&date=2026-06-16`);
  await eventBlock("Review").waitFor();

  await dragEvent("Review", { date: "2026-06-16", time: "10:00" }, { date: "2026-06-16", time: "14:30" });
  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-16T12:30:00.000Z");
  expect(await readEvent(id)).toMatchObject({ end: "2026-06-16T13:30:00.000Z" });

  await dragBottomEdge("Review", { date: "2026-06-16", time: "16:00" });
  await eventually(async () => (await readEvent(id))?.end).toBe("2026-06-16T14:00:00.000Z");
  expect(await readEvent(id)).toMatchObject({ start: "2026-06-16T12:30:00.000Z" });
});

test("in the month view, dragging an event to another day moves it there at the same times", async () => {
  const { id } = await createEvent({ title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:30:00+02:00" });
  await page.goto(`${calendar.config.appUrl}/?view=month&date=2026-06-16`);
  const chip = eventBlock("Review");
  await chip.waitFor();
  const from = (await chip.boundingBox())!;
  const target = (await day("2026-06-25").boundingBox())!;

  await drag(
    { x: from.x + from.width / 2, y: from.y + from.height / 2 },
    { x: target.x + target.width / 2, y: target.y + target.height - 8 },
  );

  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-25T08:00:00.000Z");
  expect(await readEvent(id)).toMatchObject({ end: "2026-06-25T09:30:00.000Z" });
  // Neither opened the event nor started a new one.
  expect(await page.getByRole("dialog").count()).toBe(0);
});

test("events in a calendar the User only views can't be dragged", async () => {
  hub.addUser("ben");
  const ben = calendar.browser();
  await signIn(calendar, hub, ben, "ben");
  const team = JSON.parse((await ben.json("POST", `${calendar.config.appUrl}/api/calendars`, { name: "Team" })).body) as { id: string };
  expect((await ben.json("POST", `${calendar.config.appUrl}/api/calendars/${team.id}/shares`, { username: "ana", role: "viewer" })).status).toBe(200);
  const res = await ben.json("POST", `${calendar.config.appUrl}/api/events`, {
    title: "Offsite",
    calendarId: team.id,
    start: "2026-06-16T10:00:00+02:00",
    end: "2026-06-16T11:00:00+02:00",
    timeZone: ZONE,
  });
  const { id } = JSON.parse(res.body) as { id: string };
  await openWeek();
  await eventBlock("Offsite").waitFor();

  await dragEvent("Offsite", { date: "2026-06-16", time: "10:00" }, { date: "2026-06-17", time: "12:00" });

  // A drag would have drawn it on Wednesday while the pointer moved (and
  // kept it there until saved); it stayed put, and nothing was tried.
  const block = (await eventBlock("Offsite").boundingBox())!;
  const tuesday = (await day("2026-06-16").boundingBox())!;
  expect(block.x).toBeGreaterThanOrEqual(tuesday.x - 1);
  expect(block.x + block.width).toBeLessThanOrEqual(tuesday.x + tuesday.width + 1);
  expect(await page.getByRole("status", { includeHidden: true }).textContent()).toBe("");
  const read = JSON.parse((await ben.json("GET", `${calendar.config.appUrl}/api/events/${id}`)).body);
  expect(read.start).toBe("2026-06-16T08:00:00.000Z");
});

test("clicking an event still opens it", async () => {
  await createEvent({ title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00" });
  await openWeek();

  await eventBlock("Review").click();

  await page.getByRole("dialog", { name: "Edit event" }).waitFor();
});

test("Duplicate in the event dialog makes a copy and opens it", async () => {
  await createEvent({ title: "Stand-up", location: "Room 1", start: "2026-06-16T09:00:00+02:00", end: "2026-06-16T09:30:00+02:00" });
  await openWeek();
  await eventBlock("Stand-up").click();

  await page.getByRole("dialog", { name: "Edit event" }).getByRole("button", { name: "Duplicate" }).click();

  await eventually(async () => (await week()).length).toBe(2);
  const [a, b] = await week();
  expect(a).toMatchObject({ title: "Stand-up", location: "Room 1", start: "2026-06-16T07:00:00.000Z" });
  expect(b).toMatchObject({ title: "Stand-up", location: "Room 1", start: "2026-06-16T07:00:00.000Z" });
  expect(a!.id).not.toBe(b!.id);
  // The copy is open: changing it leaves the original alone.
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.getByLabel("Title").fill("Retro");
  await dialog.getByRole("button", { name: "Save" }).click();
  await eventually(async () => (await week()).map((e) => e.title)).toEqual(["Retro", "Stand-up"]);
});

test("undo removes a duplicate", async () => {
  await createEvent({ title: "Stand-up", start: "2026-06-16T09:00:00+02:00", end: "2026-06-16T09:30:00+02:00" });
  await openWeek();
  await eventBlock("Stand-up").click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.getByRole("button", { name: "Duplicate" }).click();
  await eventually(async () => (await week()).length).toBe(2);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await undoButton().click();

  await eventually(async () => (await week()).length).toBe(1);
});

test("the event dialog moves an event to another calendar, and undo moves it back", async () => {
  const work = JSON.parse((await api("POST", "/calendars", { name: "Work", color: "#0b8043" })).body) as { id: string };
  const { id, calendarId: personal } = await createEvent({ title: "Stand-up", start: "2026-06-16T09:00:00+02:00", end: "2026-06-16T09:30:00+02:00" });
  await openWeek();
  await eventBlock("Stand-up").click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });

  await dialog.getByLabel("Calendar").selectOption({ label: "Work" });
  await dialog.getByRole("button", { name: "Save" }).click();

  await eventually(async () => (await readEvent(id))?.calendarId).toBe(work.id);
  // Drawn in the new calendar's color.
  await eventually(() => eventBlock("Stand-up").getAttribute("style"))
    .toMatch(/background: rgb\(11, 128, 67\)/);

  await undoButton().click();

  await eventually(async () => (await readEvent(id))?.calendarId).toBe(personal);
});

test("a new event can be put in a chosen calendar", async () => {
  const work = JSON.parse((await api("POST", "/calendars", { name: "Work" })).body) as { id: string };
  await openWeek();
  await page.mouse.click(await centerX("2026-06-16"), (await yAt("2026-06-16", "10:00")) + 5);
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Title").fill("Dentist");
  await dialog.getByLabel("Calendar").selectOption({ label: "Work" });
  await dialog.getByRole("button", { name: "Save" }).click();

  await eventually(async () => (await week()).map((e) => e.calendarId)).toEqual([work.id]);
});

/** The Undo button in the status bar after a change. */
function undoButton(): Locator {
  return page.getByRole("status").getByRole("button", { name: "Undo" });
}

test("undo puts a dragged event back", async () => {
  const { id } = await createEvent({ title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:30:00+02:00" });
  await openWeek();
  await eventBlock("Review").waitFor();
  await dragEvent("Review", { date: "2026-06-16", time: "10:00" }, { date: "2026-06-18", time: "13:15" });
  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-18T11:15:00.000Z");

  await undoButton().click();

  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-16T08:00:00.000Z");
  expect(await readEvent(id)).toMatchObject({ end: "2026-06-16T09:30:00.000Z" });
  await eventually(() => undoButton().count()).toBe(0);
});

test("undo removes an event just created", async () => {
  await openWeek();
  await page.mouse.click(await centerX("2026-06-16"), (await yAt("2026-06-16", "10:00")) + 5);
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Title").fill("Dentist");
  await dialog.getByRole("button", { name: "Save" }).click();
  await eventually(async () => (await week()).map((e) => e.title)).toEqual(["Dentist"]);

  await undoButton().click();

  await eventually(async () => (await week()).length).toBe(0);
  await eventually(() => eventBlock("Dentist").count()).toBe(0);
});

test("undo reverts an edit made in the dialog", async () => {
  const { id } = await createEvent({ title: "Stand-up", location: "Room 1", start: "2026-06-16T09:00:00+02:00", end: "2026-06-16T09:30:00+02:00" });
  await openWeek();
  await eventBlock("Stand-up").click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.getByLabel("Title").fill("Planning");
  await dialog.getByLabel("Location").fill("Room 4");
  await dialog.getByRole("button", { name: "Save" }).click();
  await eventually(async () => (await readEvent(id))?.title).toBe("Planning");

  await undoButton().click();

  await eventually(async () => (await readEvent(id))?.title).toBe("Stand-up");
  expect(await readEvent(id)).toMatchObject({ location: "Room 1" });
  await eventBlock("Stand-up").waitFor();
});

test("undo brings back a deleted event", async () => {
  await createEvent({ title: "Stand-up", location: "Room 1", start: "2026-06-16T09:00:00+02:00", end: "2026-06-16T09:30:00+02:00" });
  await openWeek();
  await eventBlock("Stand-up").click();
  await page.getByRole("dialog", { name: "Edit event" }).getByRole("button", { name: "Delete" }).click();
  await eventually(async () => (await week()).length).toBe(0);

  await undoButton().click();

  await eventually(async () => (await week()).length).toBe(1);
  expect(await week()).toMatchObject([
    { title: "Stand-up", location: "Room 1", start: "2026-06-16T07:00:00.000Z", end: "2026-06-16T07:30:00.000Z" },
  ]);
  await eventBlock("Stand-up").waitFor();
});

test("Ctrl+Z undoes the last change, and only the last one", async () => {
  const { id } = await createEvent({ title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00" });
  await openWeek();
  await eventBlock("Review").waitFor();
  await dragEvent("Review", { date: "2026-06-16", time: "10:00" }, { date: "2026-06-16", time: "12:00" });
  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-16T10:00:00.000Z");
  await dragEvent("Review", { date: "2026-06-16", time: "12:00" }, { date: "2026-06-17", time: "12:00" });
  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-17T10:00:00.000Z");

  await page.keyboard.press("Control+z");

  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-16T10:00:00.000Z");
  await eventually(() => undoButton().count()).toBe(0);
});

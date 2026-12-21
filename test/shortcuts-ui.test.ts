import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Keyboard shortcuts and the shortcut list, and moving and resizing events
// with the keyboard (and all-day bars with the mouse), in a real browser.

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
  await ana.json("PATCH", `${calendar.config.appUrl}/api/me`, { timeZone: ZONE });
  ({ page } = await openPage(chromium, calendar, { signedIn: ana, timezoneId: ZONE }));
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

async function api(method: string, path: string, body?: unknown) {
  return ana.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function createEvent(event: Record<string, unknown>): Promise<{ id: string }> {
  const res = await api("POST", "/events", { timeZone: ZONE, ...event });
  expect(res.status).toBe(201);
  return JSON.parse(res.body);
}

async function readEvent(id: string): Promise<{ start: string; end: string }> {
  return JSON.parse((await api("GET", `/events/${id}`)).body);
}

async function open(query: string) {
  await page.goto(`${calendar.config.appUrl}/?${query}`);
  await page.locator("[data-view]").waitFor();
}

function place(): { view: string | null; date: string | null } {
  const url = new URL(page.url());
  return { view: url.searchParams.get("view"), date: url.searchParams.get("date") };
}

function eventBlock(title: string): Locator {
  return page.getByRole("main").getByRole("button", { name: new RegExp(`^${title},`) });
}

test("letter keys switch views, move between periods and come back to today", async () => {
  await page.clock.setFixedTime(new Date("2026-03-10T12:00:00+01:00"));
  await open("view=week&date=2026-06-16");

  await page.keyboard.press("m");
  await eventually(() => place().view).toBe("month");
  await expect(page.locator('[data-view]').getAttribute("class")).resolves.toContain("month");
  await page.keyboard.press("d");
  await eventually(() => place().view).toBe("day");
  await page.keyboard.press("j");
  await eventually(() => place().date).toBe("2026-06-17");
  await page.keyboard.press("k");
  await page.keyboard.press("k");
  await eventually(() => place().date).toBe("2026-06-15");
  await page.keyboard.press("y");
  await eventually(() => place().view).toBe("year");
  await page.keyboard.press("a");
  await eventually(() => place().view).toBe("agenda");
  await page.keyboard.press("x");
  await eventually(() => place().view).toBe("custom");
  await page.keyboard.press("w");
  await eventually(() => place().view).toBe("week");
  await page.keyboard.press("t");
  await eventually(() => place().date).toBe("2026-03-10");
});

test("c opens a new event, and shortcuts do nothing while typing", async () => {
  await open("view=week&date=2026-06-16");
  await page.keyboard.press("c");
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.waitFor();
  await dialog.getByLabel("Title").fill("max");
  await expect(dialog.getByLabel("Title").inputValue()).resolves.toBe("max");
  expect(place().view).toBe("week");
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "detached" });
  const res = await api("GET", `/occurrences?${new URLSearchParams({ start: "2026-06-15T00:00:00Z", end: "2026-06-23T00:00:00Z", timeZone: ZONE })}`);
  expect(JSON.parse(res.body).occurrences.map((o: { title: string }) => o.title)).toEqual(["max"]);
});

test("? shows the list of shortcuts", async () => {
  await open("view=week&date=2026-06-16");
  await page.keyboard.press("Shift+?");
  const list = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await list.waitFor();
  for (const text of ["Day view", "Week view", "Month view", "Year view", "Agenda", "Today", "Next period", "Previous period", "New event", "Undo"]) {
    await list.getByText(text, { exact: true }).waitFor();
  }
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
  // Also reachable without a keyboard.
  await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
  await list.waitFor();
});

test("arrow keys move a focused event, and Shift+arrows change its length", async () => {
  const { id } = await createEvent({ title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00" });
  await open("view=week&date=2026-06-16");
  await eventBlock("Review").focus();

  await page.keyboard.press("ArrowDown");
  await eventually(async () => (await readEvent(id)).start).toBe("2026-06-16T08:15:00.000Z");
  await page.keyboard.press("ArrowRight");
  await eventually(async () => (await readEvent(id)).start).toBe("2026-06-17T08:15:00.000Z");
  // Focus follows the event to its new day.
  await eventually(() => page.evaluate<string>("document.activeElement?.getAttribute('aria-label') ?? ''")).toMatch(/^Review,/);
  await page.keyboard.press("Shift+ArrowDown");
  await eventually(async () => (await readEvent(id)).end).toBe("2026-06-17T09:30:00.000Z");
  expect((await readEvent(id)).start).toBe("2026-06-17T08:15:00.000Z");
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("Shift+ArrowUp");
  await eventually(async () => (await readEvent(id)).end).toBe("2026-06-17T09:00:00.000Z");
});

test("arrow keys move an all-day event in the month view by days and weeks", async () => {
  const { id } = await createEvent({ title: "Trip", allDay: true, start: "2026-06-16", end: "2026-06-18" });
  await open("view=month&date=2026-06-16");
  await page.getByRole("main").getByRole("button", { name: /^Trip,/ }).first().focus();
  await page.keyboard.press("ArrowRight");
  await eventually(async () => await readEvent(id)).toMatchObject({ start: "2026-06-17", end: "2026-06-19" });
  await page.keyboard.press("ArrowDown");
  await eventually(async () => await readEvent(id)).toMatchObject({ start: "2026-06-24", end: "2026-06-26" });
});

test("all-day bars in the week view can be dragged to other days", async () => {
  const { id } = await createEvent({ title: "Offsite", allDay: true, start: "2026-06-16", end: "2026-06-17" });
  await open("view=week&date=2026-06-16");
  const bar = eventBlock("Offsite");
  const box = (await bar.boundingBox())!;
  const target = (await page.locator('[data-date="2026-06-18"]').boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 10, y);
  await page.mouse.down();
  await page.mouse.move(target.x + 10, y, { steps: 12 });
  await page.mouse.up();
  await eventually(async () => await readEvent(id)).toMatchObject({ start: "2026-06-18", end: "2026-06-19" });
});

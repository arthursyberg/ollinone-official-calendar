import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// UI flows in a real browser, against the same seam 1 setup.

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

async function createEvent(event: Record<string, unknown>) {
  const res = await ana.json("POST", `${calendar.config.appUrl}/api/events`, { timeZone: ZONE, ...event });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as { id: string };
}

async function occurrences() {
  const range = new URLSearchParams({ start: "2026-06-15T00:00:00+02:00", end: "2026-06-22T00:00:00+02:00", timeZone: ZONE });
  const res = await ana.json("GET", `${calendar.config.appUrl}/api/occurrences?${range}`);
  return JSON.parse(res.body).occurrences as Record<string, unknown>[];
}

async function openWeek(date = "2026-06-16") {
  await page.goto(`${calendar.config.appUrl}/?date=${date}`);
  await page.getByRole("grid").waitFor();
}

function day(date: string): Locator {
  return page.locator(`[data-date="${date}"]`);
}

/** The point in a day column at a local time ("14:30"); the column spans 24 hours top to bottom. */
async function pointAt(date: string, time: string) {
  await day(date).scrollIntoViewIfNeeded();
  const box = (await day(date).boundingBox())!;
  const [h, m] = time.split(":").map(Number);
  return { x: box.x + box.width / 2, y: box.y + (box.height * (h! * 60 + m!)) / (24 * 60) };
}

function eventBlock(title: string): Locator {
  return page.getByRole("button", { name: new RegExp(`^${title}`) });
}

async function boxOf(locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  return (await locator.boundingBox())!;
}

test("the week view shows the User's events in their days, overlapping ones side by side", async () => {
  await createEvent({ title: "Design review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00" });
  await createEvent({ title: "One to one", start: "2026-06-16T10:30:00+02:00", end: "2026-06-16T11:30:00+02:00" });
  await createEvent({ title: "Lunch", start: "2026-06-17T12:00:00+02:00", end: "2026-06-17T13:00:00+02:00" });

  await openWeek();

  await expect.poll(() => eventBlock("Lunch").count()).toBe(1);
  const tuesday = await boxOf(day("2026-06-16"));
  const wednesday = await boxOf(day("2026-06-17"));
  const review = await boxOf(eventBlock("Design review"));
  const oneToOne = await boxOf(eventBlock("One to one"));
  const lunch = await boxOf(eventBlock("Lunch"));

  // In the right columns and at the right times.
  for (const box of [review, oneToOne]) {
    expect(box.x).toBeGreaterThanOrEqual(tuesday.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(tuesday.x + tuesday.width + 1);
  }
  expect(lunch.x).toBeGreaterThanOrEqual(wednesday.x - 1);
  expect(review.y).toBeCloseTo((await pointAt("2026-06-16", "10:00")).y, -1);
  expect(lunch.y).toBeCloseTo((await pointAt("2026-06-17", "12:00")).y, -1);
  // Side by side: neither covers the other.
  const [left, right] = review.x < oneToOne.x ? [review, oneToOne] : [oneToOne, review];
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1);
  // Each takes about half the day's width.
  expect(review.width).toBeLessThan(tuesday.width * 0.6);
  expect(lunch.width).toBeGreaterThan(wednesday.width * 0.8);
});

test("the header shows the signed-in User and the week, with Sign out", async () => {
  await openWeek();

  await expect.poll(() => page.getByText("ana", { exact: true }).count()).toBeGreaterThan(0);
  expect(await page.getByRole("button", { name: "Sign out" }).count()).toBe(1);
  expect(await page.getByRole("heading", { level: 1 }).textContent()).toMatch(/June 2026/);
});

test("dragging across the grid creates an event for that time", async () => {
  await openWeek();
  const from = await pointAt("2026-06-16", "14:00");
  const to = await pointAt("2026-06-16", "15:30");

  await page.mouse.move(from.x, from.y + 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y - 2, { steps: 8 });
  await page.mouse.up();

  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.waitFor();
  expect(await dialog.getByLabel("Start").inputValue()).toBe("2026-06-16T14:00");
  expect(await dialog.getByLabel("End", { exact: true }).inputValue()).toBe("2026-06-16T15:30");
  await dialog.getByLabel("Title").fill("Dentist");
  await dialog.getByRole("button", { name: "Save" }).click();

  await eventBlock("Dentist").waitFor();
  expect(await occurrences()).toMatchObject([
    { title: "Dentist", start: "2026-06-16T12:00:00.000Z", end: "2026-06-16T13:30:00.000Z", timeZone: ZONE },
  ]);
});

test("the event dialog edits every field", async () => {
  const { id } = await createEvent({ title: "Stand-up", start: "2026-06-16T09:00:00+02:00", end: "2026-06-16T09:30:00+02:00" });
  await openWeek();

  await eventBlock("Stand-up").click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.waitFor();
  expect(await dialog.getByLabel("Title").inputValue()).toBe("Stand-up");
  await dialog.getByLabel("Title").fill("Planning");
  await dialog.getByLabel("Start").fill("2026-06-18T13:00");
  await dialog.getByLabel("End", { exact: true }).fill("2026-06-18T15:00");
  await dialog.getByLabel("Location").fill("Room 4");
  await dialog.getByLabel("Description").fill("Bring the roadmap.");
  await dialog.getByLabel("Show as").selectOption("free");
  await dialog.getByLabel("Visibility").selectOption("private");
  await dialog.getByRole("button", { name: "Save" }).click();

  await eventBlock("Planning").waitFor();
  const res = await ana.json("GET", `${calendar.config.appUrl}/api/events/${id}`);
  expect(JSON.parse(res.body)).toMatchObject({
    title: "Planning",
    start: "2026-06-18T11:00:00.000Z",
    end: "2026-06-18T13:00:00.000Z",
    location: "Room 4",
    description: "Bring the roadmap.",
    showAs: "free",
    visibility: "private",
  });
  const thursday = await boxOf(day("2026-06-18"));
  expect((await boxOf(eventBlock("Planning"))).x).toBeGreaterThanOrEqual(thursday.x - 1);
});

test("an event whose end is before its start can't be saved, and says why", async () => {
  await createEvent({ title: "Stand-up", start: "2026-06-16T09:00:00+02:00", end: "2026-06-16T09:30:00+02:00" });
  await openWeek();

  await eventBlock("Stand-up").click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.getByLabel("End", { exact: true }).fill("2026-06-16T08:00");
  await dialog.getByRole("button", { name: "Save" }).click();

  await dialog.getByRole("alert").waitFor();
  expect(await occurrences()).toMatchObject([{ end: "2026-06-16T07:30:00.000Z" }]);
});

test("an event can be deleted from its dialog", async () => {
  await createEvent({ title: "Stand-up", start: "2026-06-16T09:00:00+02:00", end: "2026-06-16T09:30:00+02:00" });
  await openWeek();

  await eventBlock("Stand-up").click();
  await page.getByRole("dialog", { name: "Edit event" }).getByRole("button", { name: "Delete" }).click();

  await expect.poll(() => eventBlock("Stand-up").count()).toBe(0);
  expect(await occurrences()).toEqual([]);
});

test("next and previous move a week at a time", async () => {
  await createEvent({ title: "Retro", start: "2026-06-23T09:00:00+02:00", end: "2026-06-23T10:00:00+02:00" });
  await openWeek();

  await page.getByRole("button", { name: "Next week" }).click();
  await eventBlock("Retro").waitFor();
  expect(await day("2026-06-23").count()).toBe(1);

  await page.getByRole("button", { name: "Previous week" }).click();
  await expect.poll(() => day("2026-06-16").count()).toBe(1);
});

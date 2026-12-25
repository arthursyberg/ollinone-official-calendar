import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { api, eventCreator } from "./harness/people.ts";

// The User's time zone, all-day events and events in other zones, in a
// real browser. The browser itself sits in Prague; the User doesn't.

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let ana: Browser;
let page: Page;

const BROWSER_ZONE = "Europe/Prague"; // UTC+2 in June
const USER_ZONE = "America/New_York"; // UTC-4 in June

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
  expect((await api(ana, "PATCH", "/me", { timeZone: USER_ZONE })).status).toBe(200);
  ({ page } = await openPage(chromium, calendar, { signedIn: ana, timezoneId: BROWSER_ZONE }));
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

const createEvent = eventCreator({ timeZone: USER_ZONE });

async function getEvent(id: string) {
  return JSON.parse((await api(ana, "GET", `/events/${id}`)).body) as Record<string, unknown>;
}

async function onlyEvent() {
  const range = new URLSearchParams({ start: "2026-06-01T00:00:00Z", end: "2026-07-01T00:00:00Z", timeZone: "UTC" });
  const found = JSON.parse((await api(ana, "GET", `/occurrences?${range}`)).body).occurrences as { eventId: string }[];
  expect(found).toHaveLength(1);
  return getEvent(found[0]!.eventId);
}

async function openWeek(date = "2026-06-16") {
  await page.goto(`${calendar.config.appUrl}/?date=${date}`);
  await page.getByRole("grid").waitFor();
}

function day(date: string): Locator {
  return page.locator(`[data-date="${date}"]`);
}

async function boxOf(locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  return (await locator.boundingBox())!;
}

/** The y of a local time ("14:30") in a day column, which spans 24 hours. */
async function yAt(date: string, time: string) {
  const box = await boxOf(day(date));
  const [h, m] = time.split(":").map(Number);
  return box.y + (box.height * (h! * 60 + m!)) / (24 * 60);
}

function eventBlock(title: string): Locator {
  return page.getByRole("button", { name: new RegExp(`^${title}`) });
}

function allDayRow(): Locator {
  return page.getByRole("row", { name: "All-day events" });
}

test("the week shows times in the User's zone, not the browser's, and follows a change of zone", async () => {
  // 10:00 in New York is 16:00 in Prague.
  await createEvent(ana, { title: "Stand-up", start: "2026-06-16T10:00:00-04:00", end: "2026-06-16T10:30:00-04:00" });
  await openWeek();

  await eventBlock("Stand-up").waitFor();
  expect((await boxOf(eventBlock("Stand-up"))).y).toBeCloseTo(await yAt("2026-06-16", "10:00"), -1);
  // The zone lives in Settings, and applies as soon as it's picked.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  expect(await settings.getByLabel("Time zone", { exact: true }).inputValue()).toBe(USER_ZONE);

  // In Tokyo (UTC+9) it is 23:00 the same day.
  await settings.getByLabel("Time zone", { exact: true }).selectOption("Asia/Tokyo");
  await settings.getByRole("button", { name: "Cancel" }).click();

  await expect
    .poll(async () => (await boxOf(eventBlock("Stand-up"))).y - (await yAt("2026-06-16", "23:00")))
    .toBeCloseTo(0, -1);
  expect(JSON.parse((await api(ana, "GET", "/me")).body).timeZone).toBe("Asia/Tokyo");
});

test("all-day and multi-day events sit in the all-day row across their days", async () => {
  await createEvent(ana, { title: "Conference", allDay: true, start: "2026-06-16", end: "2026-06-19" });
  // Two days and a bit: shown with the all-day events too.
  await createEvent(ana, { title: "Road trip", start: "2026-06-18T09:00:00-04:00", end: "2026-06-20T18:00:00-04:00" });
  await createEvent(ana, { title: "Lunch", start: "2026-06-17T12:00:00-04:00", end: "2026-06-17T13:00:00-04:00" });
  await openWeek();

  await eventBlock("Conference").waitFor();
  const row = await boxOf(allDayRow());
  const conference = await boxOf(eventBlock("Conference"));
  const trip = await boxOf(eventBlock("Road trip"));
  const tuesday = await boxOf(day("2026-06-16"));
  const thursday = await boxOf(day("2026-06-18"));
  const saturday = await boxOf(day("2026-06-20"));

  for (const box of [conference, trip]) {
    expect(box.y).toBeGreaterThanOrEqual(row.y - 1);
    expect(box.y + box.height).toBeLessThanOrEqual(row.y + row.height + 1);
  }
  // Tuesday to Thursday, the 19th not included.
  expect(conference.x).toBeCloseTo(tuesday.x, -1);
  expect(conference.x + conference.width).toBeCloseTo(thursday.x + thursday.width, -1);
  expect(trip.x).toBeCloseTo(thursday.x, -1);
  expect(trip.x + trip.width).toBeCloseTo(saturday.x + saturday.width, -1);
  // They overlap on Thursday, so they sit on separate lines.
  expect(Math.abs(trip.y - conference.y)).toBeGreaterThan(conference.height - 2);
  // Short events stay in the grid.
  expect((await boxOf(eventBlock("Lunch"))).y).toBeGreaterThan(row.y + row.height);
});

test("an all-day event is on the same dates whatever the User's zone", async () => {
  await createEvent(ana, { title: "Holiday", allDay: true, start: "2026-06-17", end: "2026-06-18", timeZone: "Asia/Tokyo" });
  await openWeek();

  await eventBlock("Holiday").waitFor();
  const wednesday = await boxOf(day("2026-06-17"));
  const holiday = await boxOf(eventBlock("Holiday"));
  expect(holiday.x).toBeCloseTo(wednesday.x, -1);
  expect(holiday.x + holiday.width).toBeCloseTo(wednesday.x + wednesday.width, -1);
});

test("month, agenda and year views put all-day events on their dates", async () => {
  // Written in Tokyo; the User is in New York, where 00:00 Tokyo is the day before.
  await createEvent(ana, { title: "Conference", allDay: true, start: "2026-06-16", end: "2026-06-18", timeZone: "Asia/Tokyo" });

  await page.goto(`${calendar.config.appUrl}/?view=month&date=2026-06-16`);
  const cell = (date: string) => page.locator(`[data-date="${date}"]`).getByRole("button", { name: /^Conference/ });
  await cell("2026-06-16").waitFor();
  expect(await cell("2026-06-15").count()).toBe(0);
  expect(await cell("2026-06-17").getAttribute("aria-label")).toMatch(/all day/);
  expect(await cell("2026-06-18").count()).toBe(0);

  await page.goto(`${calendar.config.appUrl}/?view=agenda&date=2026-06-15`);
  await page.getByRole("button", { name: /^Conference/ }).first().waitFor();
  const days = await page.locator("section.agenda-day").evaluateAll((sections) =>
    sections.filter((s) => s.textContent?.includes("Conference")).map((s) => s.getAttribute("aria-labelledby")),
  );
  expect(days).toEqual(["agenda-2026-06-16", "agenda-2026-06-17"]);

  await page.goto(`${calendar.config.appUrl}/?view=year&date=2026-06-16`);
  await expect.poll(() => page.locator('[data-date="2026-06-16"]').getAttribute("aria-label")).toMatch(/1 event/);
  expect(await page.locator('[data-date="2026-06-15"]').getAttribute("aria-label")).not.toMatch(/event/);
  expect(await page.locator('[data-date="2026-06-18"]').getAttribute("aria-label")).not.toMatch(/event/);
});

test("the dialog creates an all-day event over the dates chosen", async () => {
  await openWeek();
  await page.mouse.click((await boxOf(day("2026-06-16"))).x + 20, await yAt("2026-06-16", "09:00"));
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.waitFor();

  await dialog.getByLabel("Title").fill("Offsite");
  await dialog.getByLabel("All day").check();
  expect(await dialog.getByLabel("Start").inputValue()).toBe("2026-06-16");
  await dialog.getByLabel("End", { exact: true }).fill("2026-06-18");
  await dialog.getByRole("button", { name: "Save" }).click();

  await eventBlock("Offsite").waitFor();
  // The last day chosen is included, so the stored end is the day after.
  expect(await onlyEvent()).toMatchObject({ allDay: true, start: "2026-06-16", end: "2026-06-19" });
});

test("the dialog writes start and end in their own zones", async () => {
  await openWeek();
  await page.mouse.click((await boxOf(day("2026-06-16"))).x + 20, await yAt("2026-06-16", "09:00"));
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.waitFor();
  // Zones sit under "More options".
  await dialog.getByText("More options").click();
  expect(await dialog.getByLabel("Time zone", { exact: true }).inputValue()).toBe(USER_ZONE);

  await dialog.getByLabel("Title").fill("Flight to London");
  await dialog.getByLabel("Start").fill("2026-06-16T18:00");
  await dialog.getByLabel("Time zone", { exact: true }).selectOption("America/Chicago");
  await dialog.getByLabel("End", { exact: true }).fill("2026-06-17T08:00");
  await dialog.getByLabel("End time zone").selectOption("Europe/London");
  await dialog.getByRole("button", { name: "Save" }).click();

  await eventBlock("Flight to London").first().waitFor();
  expect(await onlyEvent()).toMatchObject({
    allDay: false,
    start: "2026-06-16T23:00:00.000Z",
    end: "2026-06-17T07:00:00.000Z",
    timeZone: "America/Chicago",
    endTimeZone: "Europe/London",
  });

  // Opened again, each end shows in its own zone.
  await eventBlock("Flight to London").first().click();
  const edit = page.getByRole("dialog", { name: "Edit event" });
  await edit.waitFor();
  expect(await edit.getByLabel("Start").inputValue()).toBe("2026-06-16T18:00");
  expect(await edit.getByLabel("End", { exact: true }).inputValue()).toBe("2026-06-17T08:00");
});

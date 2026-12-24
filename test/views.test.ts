import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { createEvent } from "./harness/people.ts";

// Every view, navigation and the view settings, in a real browser.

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

async function newEvent(title: string, start: string, end: string) {
  await createEvent(ana, { title, start, end, timeZone: ZONE });
}

async function setSettings(changes: Record<string, unknown>) {
  const res = await ana.json("PATCH", `${calendar.config.appUrl}/api/settings`, changes);
  expect(res.status).toBe(200);
}

async function settings() {
  return JSON.parse((await ana.json("GET", `${calendar.config.appUrl}/api/settings`)).body);
}

/** Opens Calendar at `?query` and waits for the view to show. */
async function open(query: string) {
  await page.goto(`${calendar.config.appUrl}/?${query}`);
  await page.locator("[data-view]").waitFor();
}

function main(): Locator {
  return page.getByRole("main");
}

function day(date: string): Locator {
  return main().locator(`[data-date="${date}"]`);
}

/** The dates of the view's day columns (or month cells), in order. */
async function dates(): Promise<string[]> {
  return main()
    .locator("[data-date]")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-date")!));
}

function event(title: string): Locator {
  return main().getByRole("button", { name: new RegExp(`^${title}`) });
}

function heading(): Promise<string | null> {
  return page.getByRole("heading", { level: 1 }).textContent();
}

function viewButton(name: string): Locator {
  return page.getByRole("group", { name: "View" }).getByRole("button", { name, exact: true });
}

/** Where the element is now, without scrolling (so boxes taken one after another compare). */
async function boxOf(locator: Locator) {
  return (await locator.boundingBox())!;
}

/** The height on screen of a local time ("14:30") in a day column spanning 24 hours. */
async function yAt(date: string, time: string) {
  const box = await boxOf(day(date));
  const [h, m] = time.split(":").map(Number);
  return box.y + (box.height * (h! * 60 + m!)) / (24 * 60);
}

test("each view shows the User's events, and the view is kept in the address", async () => {
  await newEvent("Design review", "2026-06-16T10:00:00+02:00", "2026-06-16T11:00:00+02:00");
  await newEvent("Retro", "2026-06-23T09:00:00+02:00", "2026-06-23T10:00:00+02:00");
  await newEvent("Offsite", "2026-09-03T09:00:00+02:00", "2026-09-03T17:00:00+02:00");

  await open("view=day&date=2026-06-16");
  await event("Design review").waitFor();
  expect(await dates()).toEqual(["2026-06-16"]);
  expect(await event("Retro").count()).toBe(0);
  expect(await heading()).toMatch(/16 June 2026/);

  await viewButton("Week").click();
  await event("Design review").waitFor();
  expect(await dates()).toEqual(["2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19", "2026-06-20", "2026-06-21"]);
  expect(new URL(page.url()).searchParams.get("view")).toBe("week");

  await viewButton("Month").click();
  await day("2026-06-23").getByRole("button", { name: /^Retro/ }).waitFor();
  expect(await day("2026-06-16").getByRole("button", { name: /^Design review/ }).count()).toBe(1);
  expect((await dates())[0]).toBe("2026-06-01");
  expect(await heading()).toMatch(/June 2026/);

  await viewButton("Year").click();
  await expect.poll(() => day("2026-09-03").getAttribute("aria-label")).toMatch(/1 event/);
  expect(await day("2026-06-16").getAttribute("aria-label")).toMatch(/1 event/);
  expect(await day("2026-06-17").getAttribute("aria-label")).not.toMatch(/event/);
  expect(await heading()).toBe("2026");

  await viewButton("Agenda").click();
  await event("Retro").waitFor();
  expect(await event("Design review").count()).toBe(1);
  expect(await event("Offsite").count()).toBe(0); // more than 30 days ahead
  // Each day's heading is named with its full date (the big date shown is short).
  expect(await main().getByRole("heading").evaluateAll((hs) => hs.map((h) => h.getAttribute("aria-label")))).toEqual([
    expect.stringMatching(/16 June/),
    expect.stringMatching(/23 June/),
  ]);

  await viewButton("4 days").click();
  await event("Design review").waitFor();
  expect(await dates()).toEqual(["2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19"]);

  // Reloading keeps the view.
  await page.reload();
  await event("Design review").waitFor();
  expect(await dates()).toEqual(["2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19"]);
});

test("clicking an event in the day, month, agenda and custom views opens it", async () => {
  await newEvent("Design review", "2026-06-16T10:00:00+02:00", "2026-06-16T11:00:00+02:00");

  for (const view of ["month", "agenda", "custom", "day"]) {
    await open(`view=${view}&date=2026-06-16`);
    await event("Design review").click();
    const dialog = page.getByRole("dialog", { name: "Edit event" });
    expect(await dialog.getByLabel("Title").inputValue()).toBe("Design review");
    await dialog.getByRole("button", { name: "Cancel" }).click();
  }
});

test("a date in the month or year view opens that day", async () => {
  await open("view=month&date=2026-06-16");
  await day("2026-06-24").getByRole("button", { name: "24 June 2026" }).click();
  await expect.poll(() => dates()).toEqual(["2026-06-24"]);
  expect(new URL(page.url()).searchParams.get("view")).toBe("day");

  await open("view=year&date=2026-06-16");
  await day("2026-11-05").click();
  await expect.poll(() => dates()).toEqual(["2026-11-05"]);
});

test("next and previous move by the view's period, and Today comes back to today", async () => {
  await page.clock.setFixedTime(new Date("2026-03-10T12:00:00+01:00"));

  await open("view=month&date=2026-06-16");
  await page.getByRole("button", { name: "Next month", exact: true }).click();
  await expect.poll(heading).toMatch(/July 2026/);
  await page.getByRole("button", { name: "Previous month", exact: true }).click();
  await page.getByRole("button", { name: "Previous month", exact: true }).click();
  await expect.poll(heading).toMatch(/May 2026/);

  await page.getByRole("button", { name: "Today" }).click();
  await expect.poll(heading).toMatch(/March 2026/);
  expect(await day("2026-03-10").count()).toBe(1);

  await open("view=day&date=2026-06-16");
  await page.getByRole("button", { name: "Next day" }).click();
  await expect.poll(() => dates()).toEqual(["2026-06-17"]);

  await open("view=year&date=2026-06-16");
  await page.getByRole("button", { name: "Next year" }).click();
  await expect.poll(heading).toBe("2027");

  await open("view=custom&date=2026-06-16");
  await page.getByRole("button", { name: "Next 4 days" }).click();
  await expect.poll(() => dates()).toEqual(["2026-06-20", "2026-06-21", "2026-06-22", "2026-06-23"]);

  await open("view=agenda&date=2026-06-16");
  await page.getByRole("button", { name: "Next 30 days" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("date")).toBe("2026-07-16");

  // The browser's back button returns to the previous date.
  await page.goBack();
  await expect.poll(() => new URL(page.url()).searchParams.get("date")).toBe("2026-06-16");
});

test("the mini month jumps to any date in two clicks, keeping the view", async () => {
  await open("view=week&date=2026-06-16");
  const mini = page.getByRole("region", { name: "Mini calendar" });
  expect(await mini.getByRole("heading").textContent()).toMatch(/June 2026/);

  await mini.getByRole("button", { name: "Show next month" }).click();
  await mini.getByRole("button", { name: "15 July 2026" }).click();

  await expect.poll(() => new URL(page.url()).searchParams.get("date")).toBe("2026-07-15");
  expect(await dates()).toEqual(["2026-07-13", "2026-07-14", "2026-07-15", "2026-07-16", "2026-07-17", "2026-07-18", "2026-07-19"]);
  // The chosen day is marked.
  expect(await mini.getByRole("button", { name: "15 July 2026" }).getAttribute("aria-current")).toBe("date");
});

test("a line shows the current time in day and week views", async () => {
  await page.clock.setFixedTime(new Date("2026-06-16T10:30:00+02:00"));

  await open("view=week");
  const line = main().locator(".now-line");
  await line.waitFor();
  expect(await line.count()).toBe(1);
  const box = await boxOf(line);
  const tuesday = await boxOf(day("2026-06-16"));
  expect(box.x).toBeGreaterThanOrEqual(tuesday.x - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(tuesday.x + tuesday.width + 1);
  expect(box.y + box.height / 2).toBeCloseTo(await yAt("2026-06-16", "10:30"), -1);

  await viewButton("Day").click();
  await expect.poll(() => dates()).toEqual(["2026-06-16"]);
  expect(await line.count()).toBe(1);

  await page.getByRole("button", { name: "Next day" }).click();
  await expect.poll(() => dates()).toEqual(["2026-06-17"]);
  expect(await line.count()).toBe(0);
});

test("time outside working hours is shaded", async () => {
  await open("view=week&date=2026-06-16");

  const tuesday = day("2026-06-16").locator(".off-hours");
  expect(await tuesday.count()).toBe(2);
  const [morning, evening] = [await boxOf(tuesday.nth(0)), await boxOf(tuesday.nth(1))];
  expect(morning.y + morning.height).toBeCloseTo(await yAt("2026-06-16", "09:00"), -1);
  expect(evening.y).toBeCloseTo(await yAt("2026-06-16", "17:00"), -1);
  // Saturday isn't a working day: shaded all day.
  const saturday = await boxOf(day("2026-06-20").locator(".off-hours"));
  expect(saturday.height).toBeGreaterThan((await boxOf(day("2026-06-20"))).height * 0.99);

  await setSettings({ workingHours: { start: "08:00", end: "12:00", days: [2] } });
  await open("view=day&date=2026-06-16");
  const shaded = day("2026-06-16").locator(".off-hours");
  expect((await boxOf(shaded.nth(0))).y + (await boxOf(shaded.nth(0))).height).toBeCloseTo(await yAt("2026-06-16", "08:00"), -1);
  expect((await boxOf(shaded.nth(1))).y).toBeCloseTo(await yAt("2026-06-16", "12:00"), -1);
  await open("view=day&date=2026-06-15");
  expect((await boxOf(day("2026-06-15").locator(".off-hours"))).height).toBeGreaterThan((await boxOf(day("2026-06-15"))).height * 0.99);
});

test("every view follows the User's week start and weekends", async () => {
  await setSettings({ weekStart: 0 });

  await open("view=week&date=2026-06-16");
  expect(await dates()).toEqual(["2026-06-14", "2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19", "2026-06-20"]);
  await open("view=month&date=2026-06-16");
  expect((await dates()).slice(0, 7)).toEqual(["2026-05-31", "2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04", "2026-06-05", "2026-06-06"]);
  const mini = page.getByRole("region", { name: "Mini calendar" });
  expect(await mini.getByRole("columnheader").first().getAttribute("aria-label")).toBe("Sunday");
  await open("view=year&date=2026-06-16");
  expect(await main().getByRole("columnheader").first().getAttribute("aria-label")).toBe("Sunday");

  await setSettings({ weekStart: 1, showWeekends: false });
  await open("view=week&date=2026-06-16");
  expect(await dates()).toEqual(["2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19"]);
  await page.getByRole("button", { name: "Next week" }).click();
  await expect.poll(() => dates()).toEqual(["2026-06-22", "2026-06-23", "2026-06-24", "2026-06-25", "2026-06-26"]);

  await open("view=month&date=2026-06-16");
  const month = await dates();
  expect(month.slice(0, 5)).toEqual(["2026-06-01", "2026-06-02", "2026-06-03", "2026-06-04", "2026-06-05"]);
  expect(month).not.toContain("2026-06-06");
  expect(month).not.toContain("2026-06-07");

  await open("view=custom&date=2026-06-19");
  expect(await dates()).toEqual(["2026-06-19", "2026-06-22", "2026-06-23", "2026-06-24"]);
  await page.getByRole("button", { name: "Previous 4 days" }).click();
  await expect.poll(() => dates()).toEqual(["2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18"]);
});

test("a second time zone shows alongside the grid", async () => {
  await open("view=week&date=2026-06-16");
  expect(await main().locator(".gutter.second").count()).toBe(0);

  await setSettings({ secondTimeZone: "America/New_York" });
  for (const view of ["week", "day", "custom"]) {
    await open(`view=${view}&date=2026-06-16`);
    const second = main().getByRole("rowheader", { name: "America/New_York" });
    await second.waitFor();
    const ten = second.locator(".hour-label").nth(9); // labels start at 01:00
    expect(await ten.textContent()).toMatch(/^0?4:00$/);
    expect((await boxOf(ten)).y).toBeCloseTo((await boxOf(main().getByRole("rowheader", { name: ZONE }).locator(".hour-label").nth(9))).y, 0);
    expect(await main().getByText("GMT-4").count()).toBe(1);
  }
});

test("the settings dialog changes the User's view settings", async () => {
  await open("view=week&date=2026-06-16");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  expect(await dialog.getByLabel("Week starts on").inputValue()).toBe("1");
  await dialog.getByLabel("Week starts on").selectOption({ label: "Sunday" });
  await dialog.getByLabel("Show weekends").uncheck();
  await dialog.getByLabel("Working hours start").fill("08:00");
  await dialog.getByLabel("Working hours end").fill("16:30");
  await dialog.getByRole("checkbox", { name: "Friday" }).uncheck();
  await dialog.getByLabel("Second time zone").fill("Asia/Tokyo");
  await dialog.getByLabel("Days in custom view").fill("3");
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect.poll(() => dates()).toEqual(["2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18", "2026-06-19"]);
  expect(await settings()).toEqual({
    weekStart: 0,
    showWeekends: false,
    workingHours: { start: "08:00", end: "16:30", days: [1, 2, 3, 4] },
    secondTimeZone: "Asia/Tokyo",
    customDays: 3,
    shareFreeBusy: true,
  });
  await main().getByRole("rowheader", { name: "Asia/Tokyo" }).waitFor();
  expect(await viewButton("3 days").count()).toBe(1);

  // An unknown zone is refused, with a message, and nothing changes.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog.getByLabel("Second time zone").fill("Mars/Olympus");
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.getByRole("alert").waitFor();
  expect((await settings()).secondTimeZone).toBe("Asia/Tokyo");
  await dialog.getByLabel("Second time zone").fill("");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await settings()).secondTimeZone).toBeNull();
});

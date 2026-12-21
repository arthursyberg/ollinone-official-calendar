import type { Browser as Chromium, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Find a time, in a real browser: the organizer sees the guests' busy
// times side by side and picks a suggested slot; a User hides their
// free/busy in Settings.

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
const pages: Page[] = [];

const ZONE = "Europe/Prague"; // UTC+2 in June

beforeAll(async () => {
  chromium = await launchChromium();
});

afterAll(async () => {
  await chromium?.close();
});

beforeEach(async () => {
  hub = await startStandInHub();
  hub.clock.set("2026-06-15T06:00:00Z");
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
});

afterEach(async () => {
  for (const p of pages.splice(0)) await p.context().close();
  await calendar?.stop();
  await hub?.stop();
});

interface Person {
  browser: Browser;
}

async function signedIn(username: string): Promise<Person> {
  hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  const person = { browser };
  await ok(person, "PATCH", "/me", { timeZone: ZONE });
  return person;
}

async function ok(person: Person, method: string, path: string, body?: unknown) {
  const res = await person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
  expect(res.status, `${method} ${path}: ${res.body}`).toBeLessThan(300);
  return JSON.parse(res.body || "null");
}

async function openWeek(person: Person): Promise<Page> {
  const { page } = await openPage(chromium, calendar, { signedIn: person.browser, timezoneId: ZONE });
  pages.push(page);
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();
  return page;
}

test("the organizer sees each guest's busy times and moves the event to a suggested slot", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const cy = await signedIn("cy");
  // Tuesday: ben is busy 09:00-12:00 (a private event), cy 13:00-14:00.
  await ok(ben, "POST", "/events", { title: "Dentist", start: "2026-06-16T09:00:00+02:00", end: "2026-06-16T12:00:00+02:00", timeZone: ZONE, visibility: "private" });
  await ok(cy, "POST", "/events", { title: "Lunch", start: "2026-06-16T13:00:00+02:00", end: "2026-06-16T14:00:00+02:00", timeZone: ZONE });
  const planning = await ok(ana, "POST", "/events", {
    title: "Planning",
    start: "2026-06-16T10:00:00+02:00",
    end: "2026-06-16T11:00:00+02:00",
    timeZone: ZONE,
    guests: ["ben", "cy"],
  });

  const page = await openWeek(ana);
  await page.getByRole("button", { name: /^Planning/ }).click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.getByRole("button", { name: "Find a time" }).click();
  const finder = page.getByRole("dialog", { name: "Find a time" });
  await finder.waitFor();

  // Busy blocks side by side, by person, with times but no titles.
  await expect.poll(() => finder.getByRole("list", { name: "ben's busy times" }).textContent()).toMatch(/\b9:00.*12:00/);
  expect(await finder.getByRole("list", { name: "cy's busy times" }).textContent()).toMatch(/13:00.*14:00/);
  // ana's own Planning counts as her busy time.
  expect(await finder.getByRole("list", { name: "ana's busy times" }).textContent()).toMatch(/10:00.*11:00/);
  expect(await finder.textContent()).not.toMatch(/Dentist|Lunch/);

  // ana's own event is in the way of 10:00, so the first is 12:00.
  const suggestions = finder.getByRole("list", { name: "Suggested times" });
  await suggestions.getByRole("button").first().waitFor();
  expect(await suggestions.getByRole("button").first().textContent()).toMatch(/12:00.*13:00/);
  await suggestions.getByRole("button", { name: /14:00.*15:00/ }).click();
  await finder.waitFor({ state: "detached" });

  expect(await dialog.getByLabel("Start", { exact: true }).inputValue()).toBe("2026-06-16T14:00");
  expect(await dialog.getByLabel("End", { exact: true }).inputValue()).toBe("2026-06-16T15:00");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await ok(ana, "GET", `/events/${planning.id}`)).start).toBe("2026-06-16T12:00:00.000Z");
});

test("the next day's free/busy is a click away", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  await ok(ben, "POST", "/events", { title: "Offsite", start: "2026-06-17T08:00:00+02:00", end: "2026-06-17T18:00:00+02:00", timeZone: ZONE });

  const page = await openWeek(ana);
  await page.keyboard.press("c");
  const dialog = page.getByRole("dialog", { name: "New event" });
  const invite = dialog.getByRole("combobox", { name: "Invite" });
  await invite.fill("ben");
  await dialog.getByRole("button", { name: "Invite", exact: true }).click();
  await dialog.getByLabel("Start", { exact: true }).fill("2026-06-16T09:00");
  await dialog.getByLabel("End", { exact: true }).fill("2026-06-16T09:30");
  await dialog.getByRole("button", { name: "Find a time" }).click();
  const finder = page.getByRole("dialog", { name: "Find a time" });
  await finder.getByRole("list", { name: "Suggested times" }).getByRole("button").first().waitFor();

  await finder.getByRole("button", { name: "Next day" }).click();
  await expect.poll(() => finder.getByRole("list", { name: "ben's busy times" }).textContent()).toMatch(/\b8:00.*18:00/);
  await finder.getByText("No time this day suits everyone.").waitFor();
  await page.keyboard.press("Escape");
  await finder.waitFor({ state: "detached" });
  await dialog.waitFor();
});

test("a User hides their free/busy in Settings; the organizer then sees it hidden", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  await ok(ana, "POST", "/events", { title: "Planning", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00", timeZone: ZONE, guests: ["ben"] });

  const bens = await openWeek(ben);
  await bens.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = bens.getByRole("dialog", { name: "Settings" });
  const share = settings.getByRole("checkbox", { name: "Let others see when I'm busy" });
  expect(await share.isChecked()).toBe(true);
  await share.uncheck();
  await settings.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await ok(ben, "GET", "/settings")).shareFreeBusy).toBe(false);

  const anas = await openWeek(ana);
  await anas.getByRole("button", { name: /^Planning/ }).click();
  await anas.getByRole("dialog", { name: "Edit event" }).getByRole("button", { name: "Find a time" }).click();
  const finder = anas.getByRole("dialog", { name: "Find a time" });
  await finder.getByText("ben keeps their free/busy hidden.").waitFor();
});

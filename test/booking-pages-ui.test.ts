import type { Browser as Chromium, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Booking pages in the browser app (#19): made and changed in a dialog
// from the sidebar, where requests are approved; and the public page a
// booker uses, in a real browser with no session.
//
// Calendar's clock: Monday 2026-06-15, 09:00 UTC (11:00 in Prague).

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let ana: Browser;
let page: Page;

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
  await api("PATCH", "/me", { timeZone: "Europe/Prague" });
  ({ page } = await openPage(chromium, calendar, { signedIn: ana, timezoneId: "Europe/Prague" }));
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

async function api(method: string, path: string, body?: unknown) {
  const res = await ana.json(method, `${calendar.config.appUrl}/api${path}`, body);
  expect(res.status, `${method} ${path}: ${res.body}`).toBeLessThan(300);
  return res.body ? JSON.parse(res.body) : null;
}

interface BookingPageJson {
  id: string;
  title: string;
  url: string;
  durations: number[];
  windows: { day: number; start: string; end: string }[];
  minimumNotice: number;
  horizonDays: number;
  requiresApproval: boolean;
  enabled: boolean;
  timeZone: string;
}

async function pages(): Promise<BookingPageJson[]> {
  return (await api("GET", "/booking-pages")).bookingPages;
}

async function open() {
  await page.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-16`);
  await page.locator("[data-view]").waitFor();
}

function sidebar() {
  return page.getByRole("region", { name: "Booking pages" });
}

test("a User makes a booking page in the dialog, then turns it off and resets its link", async () => {
  await open();

  await sidebar().getByRole("button", { name: "New booking page" }).click();
  const dialog = page.getByRole("dialog", { name: "New booking page" });
  await dialog.getByLabel("Title", { exact: true }).fill("An hour with Ana");
  await dialog.getByRole("checkbox", { name: "30 minutes" }).uncheck();
  await dialog.getByRole("checkbox", { name: "60 minutes" }).check();
  await dialog.getByRole("checkbox", { name: "Friday" }).uncheck();
  await dialog.getByLabel("Monday to").fill("12:00");
  await dialog.getByLabel("Minimum notice (hours)").fill("2");
  await dialog.getByLabel("How far ahead (days)").fill("7");
  await dialog.getByRole("checkbox", { name: /Approve each booking/ }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await pages()).length).toBe(1);

  const [made] = await pages();
  expect(made).toMatchObject({
    title: "An hour with Ana",
    durations: [60],
    windows: [
      { day: 1, start: "09:00", end: "12:00" },
      { day: 2, start: "09:00", end: "17:00" },
      { day: 3, start: "09:00", end: "17:00" },
      { day: 4, start: "09:00", end: "17:00" },
    ],
    minimumNotice: 120,
    horizonDays: 7,
    requiresApproval: true,
    enabled: true,
    timeZone: "Europe/Prague",
  });

  await sidebar().getByRole("button", { name: "Edit An hour with Ana" }).click();
  const edit = page.getByRole("dialog", { name: "Booking page" });
  expect(await edit.getByLabel("Link").inputValue()).toBe(made!.url);
  await edit.getByRole("checkbox", { name: "Taking bookings" }).uncheck();
  await edit.getByRole("button", { name: "Reset link" }).click();
  await page.getByRole("alertdialog", { name: "Reset the link?" }).getByRole("button", { name: "Reset link" }).click();
  await expect.poll(() => edit.getByLabel("Link").inputValue()).not.toBe(made!.url);
  await edit.getByRole("button", { name: "Save" }).click();
  await sidebar().getByText("Off").waitFor();

  const [changed] = await pages();
  expect(changed!.enabled).toBe(false);
  expect(changed!.url).not.toBe(made!.url);
  expect((await calendar.browser().get(made!.url)).status).toBe(404);

  await sidebar().getByRole("button", { name: "Edit An hour with Ana" }).click();
  await page.getByRole("dialog", { name: "Booking page" }).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("alertdialog", { name: "Delete An hour with Ana?" }).getByRole("button", { name: "Delete booking page" }).click();
  await expect.poll(() => sidebar().getByRole("button", { name: "Edit An hour with Ana" }).count()).toBe(0);
  expect(await pages()).toEqual([]);
});

test("a booker books on the public page; the owner approves the request from the sidebar and sees the event", async () => {
  const made = (await api("POST", "/booking-pages", {
    title: "An hour with Ana",
    durations: [60],
    windows: [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "12:00" })),
    minimumNotice: 120,
    horizonDays: 7,
    requiresApproval: true,
  })) as BookingPageJson;
  await open();

  const { page: public_, context } = await openPage(chromium, calendar, { signedIn: "nobody", timezoneId: "Europe/Prague", context: { bypassCSP: true } });
  await public_.goto(made.url);
  await public_.getByRole("heading", { name: "An hour with Ana", level: 1 }).waitFor();
  await public_.getByRole("link", { name: "09:00" }).first().click();
  await public_.getByLabel("Your name").fill("Zoe Booker");
  await public_.getByRole("button", { name: "Book" }).click();
  await expect.poll(() => public_.getByRole("status").textContent()).toBe("Waiting for confirmation. You'll get the answer here.");
  await public_.getByText("Tuesday, June 16, 2026, 09:00 – 10:00 (Europe/Prague)").waitFor();
  await context.close();

  // The request appears by live update.
  await sidebar().getByRole("button", { name: "Approve Zoe Booker's booking" }).click();

  await page.getByRole("main").getByText("Zoe Booker (An hour with Ana)").waitFor();
  await expect.poll(() => sidebar().getByRole("button", { name: "Approve Zoe Booker's booking" }).count()).toBe(0);
});

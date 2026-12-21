import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Reminders in the browser app: on events and as calendar defaults, the
// in-page alert when one comes due, and the devices that get them.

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
  hub = await startStandInHub(); // its clock starts at 2026-06-15T09:00:00Z
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
  hub.addUser("ana");
  ana = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
  ({ page } = await openPage(chromium, calendar, { signedIn: ana, timezoneId: "UTC" }));
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

async function ok(method: string, path: string, body?: unknown) {
  const res = await ana.json(method, `${calendar.config.appUrl}/api${path}`, body);
  expect(res.status, `${method} ${path}: ${res.body}`).toBeLessThan(300);
  return res.body ? JSON.parse(res.body) : null;
}

async function createEvent(event: Record<string, unknown>): Promise<{ id: string; calendarId: string }> {
  return ok("POST", "/events", { timeZone: "UTC", ...event });
}

async function openDay(date = "2026-06-15") {
  await page.goto(`${calendar.config.appUrl}/?view=day&date=${date}`);
  await page.locator('[data-live="connected"]').waitFor();
}

function main(): Locator {
  return page.getByRole("main");
}

test("a User adds reminders to an event in its dialog", async () => {
  const event = await createEvent({ title: "Dentist", start: "2026-06-15T14:00:00Z", end: "2026-06-15T15:00:00Z" });
  await openDay();

  await main().getByRole("button", { name: /Dentist/ }).click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  const reminders = dialog.getByRole("group", { name: "Reminders" });
  await reminders.getByText("No reminders").waitFor();
  await reminders.getByRole("button", { name: "Add reminder" }).click();
  await reminders.getByRole("button", { name: "Add reminder" }).click();
  await reminders.getByLabel("Reminder 2", { exact: true }).selectOption({ label: "1 day before" });
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "hidden" });

  await expect.poll(() => ok("GET", `/events/${event.id}/reminders`)).toEqual({ reminders: [10, 1440], useDefault: false });

  // Removing one and going back to the calendar's defaults.
  await main().getByRole("button", { name: /Dentist/ }).click();
  await reminders.getByRole("button", { name: "Remove reminder (10 minutes before)" }).click();
  await dialog.getByRole("button", { name: "Use the calendar's default reminders" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "hidden" });
  await expect.poll(() => ok("GET", `/events/${event.id}/reminders`)).toEqual({ reminders: [], useDefault: true });
});

test("a new event is saved with the reminders chosen in its dialog", async () => {
  await openDay();
  const column = page.locator('[data-date="2026-06-15"]');
  await column.scrollIntoViewIfNeeded();
  const box = (await column.boundingBox())!;
  await page.mouse.click(box.x + 20, box.y + (box.height * 9.5) / 24);
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Title").fill("Call Bo");
  await dialog.getByRole("group", { name: "Reminders" }).getByRole("button", { name: "Add reminder" }).click();
  await dialog.getByLabel("Reminder 1", { exact: true }).selectOption({ label: "At start" });
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "hidden" });

  const range = new URLSearchParams({ start: "2026-06-15T00:00:00Z", end: "2026-06-16T00:00:00Z", timeZone: "UTC" });
  const [created] = (await ok("GET", `/occurrences?${range}`)).occurrences;
  expect(created.title).toBe("Call Bo");
  await expect.poll(() => ok("GET", `/events/${created.eventId}/reminders`)).toEqual({ reminders: [0], useDefault: false });
});

test("a new event starts with its calendar's default reminders, set in the calendar's settings", async () => {
  await openDay();
  await page.getByRole("complementary").getByRole("button", { name: "Settings for ana" }).click();
  const settings = page.getByRole("dialog", { name: "Calendar settings" });
  const defaults = settings.getByRole("group", { name: "Default reminders" });
  await defaults.getByRole("button", { name: "Add reminder" }).click();
  await settings.getByRole("status").getByText("Saved").waitFor();
  const [own] = (await ok("GET", "/calendars")).calendars;
  expect(await ok("GET", `/calendars/${own.id}/reminders`)).toEqual({ reminders: [10] });
  await settings.getByRole("button", { name: "Cancel" }).click();

  const event = await createEvent({ title: "Gym", start: "2026-06-15T18:00:00Z", end: "2026-06-15T19:00:00Z" });
  await page.reload();
  await main().getByRole("button", { name: /Gym/ }).click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await expect.poll(() => dialog.getByLabel("Reminder 1", { exact: true }).inputValue()).toBe("10");
  await dialog.getByText("The calendar's default reminders").waitFor();
  expect(await ok("GET", `/events/${event.id}/reminders`)).toEqual({ reminders: [10], useDefault: true });
});

test("a reminder that comes due while Calendar is open shows an alert that opens the event", async () => {
  const event = await createEvent({ title: "Dentist", location: "Main St 4", start: "2026-06-16T10:00:00Z", end: "2026-06-16T10:30:00Z" });
  await ok("PUT", `/events/${event.id}/reminders`, { reminders: [30] });
  await openDay("2026-06-15");

  calendar.clock.set("2026-06-16T09:30:00Z");
  const alert = page.getByRole("region", { name: "Reminders" }).getByRole("alert");
  await alert.getByText("Dentist").waitFor();
  await alert.getByText("Tue 16 Jun, 10:00 – 10:30").waitFor();
  await alert.getByText("Main St 4").waitFor();

  await alert.getByRole("button", { name: "Open" }).click();
  await page.getByRole("dialog", { name: "Edit event" }).waitFor();
  expect(new URL(page.url()).searchParams.get("date")).toBe("2026-06-16");
  expect(await alert.count()).toBe(0);
});

test("Settings lists the devices that get reminders; one can be removed, and this browser added", async () => {
  await ok("POST", "/devices", { ...calendar.push.subscribe(), name: "Old laptop" });
  // Headless Chromium has no push service: subscribing gets a stand-in subscription.
  const subscription = calendar.push.subscribe();
  await page.context().grantPermissions(["notifications"]);
  await page.addInitScript((json) => {
    const w = globalThis as unknown as { PushManager: { prototype: Record<string, unknown> } };
    let current: unknown = null;
    const fake = { endpoint: json.endpoint, options: {}, toJSON: () => json, unsubscribe: async () => ((current = null), true) };
    w.PushManager.prototype.getSubscription = async () => current;
    w.PushManager.prototype.subscribe = async () => (current = fake);
  }, subscription);
  await openDay();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const devices = settings.getByRole("list", { name: "Devices" });
  await devices.getByText("Old laptop").waitFor();
  await settings.getByRole("button", { name: "Remove Old laptop" }).click();
  await settings.getByText("No devices get your reminders.").waitFor();
  expect((await ok("GET", "/devices")).devices).toEqual([]);

  await settings.getByRole("button", { name: "Get reminders on this device" }).click();
  await devices.getByText("(this device)").waitFor();
  const [added] = (await ok("GET", "/devices")).devices;
  expect(added).toMatchObject({ endpoint: subscription.endpoint, name: expect.stringMatching(/^Chrome/) });
  expect(await settings.getByRole("button", { name: "Get reminders on this device" }).count()).toBe(0);
});

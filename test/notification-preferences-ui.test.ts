import type { Browser as Chromium, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Choosing which notifications to get, in the Settings dialog.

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
  ({ page } = await openPage(chromium, calendar, { signedIn: ana, timezoneId: "UTC" }));
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

async function preferences() {
  const res = await ana.json("GET", `${calendar.config.appUrl}/api/notification-preferences`);
  return JSON.parse(res.body);
}

async function openSettings() {
  await page.goto(`${calendar.config.appUrl}/?view=day&date=2026-06-15`);
  await page.locator('[data-live="connected"]').waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  return page.getByRole("dialog", { name: "Settings" }).getByRole("group", { name: "Notify me about" });
}

test("a User chooses in Settings which notifications they get, at once and for good", async () => {
  let kinds = await openSettings();
  for (const name of ["Reminders", "New invitations", "Changes and cancellations", "Guests' answers"]) {
    await expect.poll(() => kinds.getByRole("checkbox", { name }).isChecked()).toBe(true);
  }

  await kinds.getByRole("checkbox", { name: "Changes and cancellations" }).uncheck();
  await expect.poll(preferences).toEqual({ reminders: true, invitations: true, changes: false, answers: true });
  await kinds.getByRole("checkbox", { name: "Reminders" }).uncheck();
  await expect.poll(preferences).toEqual({ reminders: false, invitations: true, changes: false, answers: true });

  kinds = await openSettings();
  await expect.poll(() => kinds.getByRole("checkbox", { name: "Reminders" }).isChecked()).toBe(false);
  expect(await kinds.getByRole("checkbox", { name: "Changes and cancellations" }).isChecked()).toBe(false);
  expect(await kinds.getByRole("checkbox", { name: "New invitations" }).isChecked()).toBe(true);
});

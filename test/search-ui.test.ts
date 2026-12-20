import type { Browser as Chromium, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Searching events in a real browser: the header's search box lists what
// it finds, and picking a result shows its day and opens it. The server's
// clock is at 2026-06-15T09:00Z.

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

async function createEvent(event: Record<string, unknown>) {
  const res = await ana.json("POST", `${calendar.config.appUrl}/api/events`, { timeZone: "UTC", ...event });
  expect(res.status, res.body).toBe(201);
  return JSON.parse(res.body) as { id: string };
}

test("searching lists matching events; picking one shows its day and opens it", async () => {
  await createEvent({ title: "Lunch with Bo", location: "Luigi's", start: "2026-07-03T12:00:00Z", end: "2026-07-03T13:00:00Z" });
  await createEvent({ title: "Standup", start: "2026-03-02T10:00:00Z", end: "2026-03-02T10:15:00Z", rrule: "FREQ=WEEKLY" });
  await createEvent({ title: "Dentist", start: "2026-06-16T08:00:00Z", end: "2026-06-16T09:00:00Z" });

  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();

  const box = page.getByRole("searchbox", { name: "Search events" });
  await box.fill("luigi");
  await box.press("Enter");
  const results = page.getByRole("region", { name: "Search results" });
  await expect.poll(() => results.getByRole("button").allInnerTexts()).toEqual([expect.stringContaining("Lunch with Bo")]);
  await expect.poll(() => results.getByRole("button").first().innerText()).toContain("Luigi's");

  await results.getByRole("button", { name: /Lunch with Bo/ }).click();
  const dialog = page.getByRole("dialog");
  await expect.poll(() => dialog.getByLabel("Title").inputValue()).toBe("Lunch with Bo");
  expect(new URL(page.url()).searchParams.get("date")).toBe("2026-07-03");
  await expect.poll(() => page.locator('[data-date="2026-07-03"]').count()).toBeGreaterThan(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // A repeating event: its next occurrence, opened as that occurrence.
  await box.fill("standup");
  await box.press("Enter");
  await expect.poll(() => results.getByRole("button").allInnerTexts()).toEqual([expect.stringContaining("Standup")]);
  await results.getByRole("button", { name: /Standup/ }).click();
  await expect.poll(() => dialog.getByLabel("Title").inputValue()).toBe("Standup");
  expect(new URL(page.url()).searchParams.get("date")).toBe("2026-06-15");
});

test("a search with no results says so, and Escape closes the results", async () => {
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();

  const box = page.getByRole("searchbox", { name: "Search events" });
  await box.fill("nothing here");
  await box.press("Enter");
  const results = page.getByRole("region", { name: "Search results" });
  await expect.poll(() => results.innerText()).toContain("No events found");
  await box.press("Escape");
  await expect.poll(() => results.count()).toBe(0);
});

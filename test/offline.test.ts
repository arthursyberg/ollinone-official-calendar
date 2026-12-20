import type { Browser as Chromium, BrowserContext, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// The installable PWA and its offline copy, in a real browser.

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let anaSub: string;
let ana: Browser;
let page: Page;
let context: BrowserContext;

const ZONE = "Europe/Prague";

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
  anaSub = hub.addUser("ana");
  ana = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
  ({ page, context } = await openPage(chromium, calendar, { signedIn: ana, timezoneId: ZONE }));
});

afterEach(async () => {
  await context?.close();
  await calendar?.stop();
  await hub?.stop();
});

test("the manifest, service worker and icons are served without a session", async () => {
  const browser = calendar.browser();

  const manifest = await browser.get(`${calendar.config.appUrl}/manifest.webmanifest`, { follow: false });
  expect(manifest.status).toBe(200);
  expect(manifest.headers.get("content-type")).toMatch(/application\/manifest\+json/);
  const parsed = JSON.parse(manifest.body);
  expect(parsed).toMatchObject({ name: "Calendar", start_url: "/", scope: "/", display: "standalone" });

  for (const icon of parsed.icons as { src: string }[]) {
    const res = await browser.get(`${calendar.config.appUrl}${icon.src}`, { follow: false });
    expect(res.status, icon.src).toBe(200);
  }

  const worker = await browser.get(`${calendar.config.appUrl}/sw.js`, { follow: false });
  expect(worker.status).toBe(200);
  expect(worker.headers.get("content-type")).toMatch(/javascript/);
  // Always checked for updates.
  expect(worker.headers.get("cache-control")).toBe("no-cache");
});

test("Calendar is installable", async () => {
  await open("view=week&date=2026-06-15");
  await controlled();

  const cdp = await context.newCDPSession(page);
  const manifest = await cdp.send("Page.getAppManifest");
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");

  expect(manifest.url).toBe(`${calendar.config.appUrl}/manifest.webmanifest`);
  expect(manifest.errors).toEqual([]);
  // Only what comes from the test browser itself: Playwright's contexts are
  // incognito, and its routed origin doesn't count as secure for install.
  const fromTestBrowser = new Set(["in-incognito", "not-from-secure-origin"]);
  expect(installabilityErrors.filter((e) => !fromTestBrowser.has(e.errorId))).toEqual([]);
});

test("recently viewed ranges stay readable offline", async () => {
  await createEvent("Standup", "2026-06-16T09:00:00+02:00", "2026-06-16T09:30:00+02:00");
  await createEvent("Retro", "2026-06-24T15:00:00+02:00", "2026-06-24T16:00:00+02:00");
  await createEvent("Unseen", "2026-09-09T10:00:00+02:00", "2026-09-09T11:00:00+02:00");
  await open("view=week&date=2026-06-15");
  await controlled();
  await open("view=week&date=2026-06-15");
  await expect.poll(() => eventTitles()).toEqual(["Standup"]);
  await page.getByRole("button", { name: "Next week" }).click();
  await expect.poll(() => eventTitles()).toEqual(["Retro"]);

  await goOffline();
  await open("view=week&date=2026-06-15");

  await expect.poll(() => eventTitles()).toEqual(["Standup"]);
  await expect.poll(() => page.getByRole("status").allTextContents()).toEqual([expect.stringMatching(/offline/i)]);
  await page.getByRole("button", { name: "Next week" }).click();
  await expect.poll(() => eventTitles()).toEqual(["Retro"]);
  await page.getByRole("button", { name: "Next week" }).click();
  await expect.poll(() => eventTitles()).toEqual([]);
});

async function createEvent(title: string, start: string, end: string) {
  const res = await ana.json("POST", `${calendar.config.appUrl}/api/events`, { title, start, end, timeZone: ZONE });
  expect(res.status).toBe(201);
}

/** Every request to Calendar fails from now on, as without a connection. */
async function goOffline() {
  await context.route(`${new URL(calendar.config.appUrl).origin}/**`, (route) => route.abort("internetdisconnected"));
}

/** The titles of the events shown in the view. */
async function eventTitles(): Promise<string[]> {
  return page
    .getByRole("main")
    .locator("[data-event] .event-title")
    .allTextContents();
}

/** Opens Calendar at `?query` and waits for the view to show. */
async function open(query: string) {
  await page.goto(`${calendar.config.appUrl}/?${query}`);
  await page.locator("[data-view]").waitFor();
}

/** Waits until the service worker controls the page. */
async function controlled() {
  await page.waitForFunction(() => navigator.serviceWorker?.controller !== null);
}

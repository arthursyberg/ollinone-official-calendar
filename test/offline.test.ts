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
// The Hub's access tokens last 15 minutes.
const PAST_ACCESS_TOKEN = 16 * 60 * 1000;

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

test("signing out wipes the offline copy", async () => {
  await seenOnline();

  // Back at the signed-out page, through the Hub's end-session endpoint.
  await Promise.all([
    page.waitForURL(`${calendar.config.appUrl}/`, { waitUntil: "load" }),
    page.getByRole("button", { name: "Sign out" }).click(),
  ]);
  await signedOutPage();

  expect(await savedCopies()).toEqual([]);
  await goOffline();
  await expect(page.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-15`)).rejects.toThrow();
});

test("an API answer fetched while sign-out is on its way is not kept", async () => {
  await seenOnline();
  const kept = (await savedCopies()).find((path) => path.startsWith("/api/occurrences"))!;
  // Another tab of Calendar on this device.
  const other = await context.newPage();
  await other.goto(`${calendar.config.appUrl}/healthz`);
  // Hold the sign-out on its way to Calendar: the session is still alive.
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let reachedCalendar!: () => void;
  const signOutSent = new Promise<void>((resolve) => (reachedCalendar = resolve));
  await context.route(`${calendar.config.appUrl}/auth/sign-out`, async (route) => {
    reachedCalendar();
    await released;
    await route.fallback();
  });

  const signedOut = page.waitForURL(`${calendar.config.appUrl}/`, { waitUntil: "load" });
  // Submitted from the page, so nothing waits for the held navigation.
  await page.locator('form[action="/auth/sign-out"]').evaluate((form) => (form as unknown as { requestSubmit(): void }).requestSubmit());
  await signOutSent;
  // A refetch (the live stream reconnecting, say) starts after the wipe but
  // before the session ends, and succeeds.
  const status = await other.evaluate(async (path) => (await fetch(path)).status, kept);
  expect(status).toBe(200);
  release();
  await signedOut;
  await signedOutPage();

  expect(await savedCopies()).toEqual([]);
});

test("a session the Hub ends wipes the offline copy at the next API call", async () => {
  await seenOnline();
  // The next API call is answered "sign in required"; the app then reloads
  // into sign-in. Within a heartbeat the live stream ends and the page asks
  // why, so that call comes by itself: a click of ours could land in the
  // middle of the reload.
  const refused = page.waitForResponse((res) => new URL(res.url()).pathname.startsWith("/api/") && res.status() === 401);
  hub.restrict(anaSub);
  calendar.clock.advance(PAST_ACCESS_TOKEN);
  await refused;

  await expect.poll(() => savedCopiesFrom(`${calendar.config.appUrl}/healthz`)).toEqual([]);
  await goOffline();
  await expect(page.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-15`)).rejects.toThrow();
});

test("a session the Hub ends wipes the offline copy when Calendar is opened again", async () => {
  await seenOnline();
  hub.deleteUser(anaSub);
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  // Sent to sign in at the Hub.
  await page.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-15`).catch(() => {});

  await expect.poll(() => savedCopiesFrom(`${calendar.config.appUrl}/healthz`)).toEqual([]);
  await goOffline();
  await expect(page.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-15`)).rejects.toThrow();
});

/** Ana has seen a week with an event online, so it's in the offline copy. */
async function seenOnline() {
  await createEvent("Standup", "2026-06-16T09:00:00+02:00", "2026-06-16T09:30:00+02:00");
  await open("view=week&date=2026-06-15");
  await controlled();
  await open("view=week&date=2026-06-15");
  await expect.poll(() => eventTitles()).toEqual(["Standup"]);
  const saved = await savedCopies();
  expect(saved).toContain("/");
  expect(saved.some((path) => path.startsWith("/api/occurrences"))).toBe(true);
}

/** The pages and API answers kept on this device for Calendar's origin (paths with query). */
async function savedCopies(): Promise<string[]> {
  return page.evaluate(async () => {
    // Runs in the page; the tests' TypeScript has no DOM types.
    const { caches } = globalThis as unknown as {
      caches: { keys(): Promise<string[]>; open(name: string): Promise<{ keys(): Promise<{ url: string }[]> }> };
    };
    const paths: string[] = [];
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) {
        const url = new URL(request.url);
        paths.push(url.pathname + url.search);
      }
    }
    return paths.filter((path) => path === "/" || path.startsWith("/api/"));
  });
}

/** `savedCopies`, looked at from `url` (a page on Calendar's origin that needs no session). */
async function savedCopiesFrom(url: string): Promise<string[]> {
  await page.goto(url);
  return savedCopies();
}

async function createEvent(title: string, start: string, end: string) {
  const res = await ana.json("POST", `${calendar.config.appUrl}/api/events`, { title, start, end, timeZone: ZONE });
  expect(res.status).toBe(201);
}

/** Every request to Calendar fails from now on, as without a connection. */
async function goOffline() {
  await context.route(`${new URL(calendar.config.appUrl).origin}/**`, (route) => route.abort("internetdisconnected"));
}

/** Waits for the page shown after sign-out. */
async function signedOutPage() {
  await page.getByRole("heading", { name: "You're signed out of Calendar" }).waitFor();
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
  await page.waitForFunction(
    () => (globalThis as unknown as { navigator: { serviceWorker?: { controller: unknown } } }).navigator.serviceWorker?.controller != null,
  );
}

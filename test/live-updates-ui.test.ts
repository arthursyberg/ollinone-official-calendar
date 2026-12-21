import type { Browser as Chromium, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Live updates in a real browser: an open page follows someone else's
// changes to a shared calendar without a reload.

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let page: Page | undefined;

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
});

afterEach(async () => {
  await page?.context().close();
  page = undefined;
  await calendar?.stop();
  await hub?.stop();
});

interface Person {
  sub: string;
  browser: Browser;
}

async function signedIn(username: string): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, browser };
}

async function api(person: Person, method: string, path: string, body?: unknown) {
  return person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function openWeek(person: Person): Promise<Page> {
  ({ page } = await openPage(chromium, calendar, { signedIn: person.browser, timezoneId: ZONE }));
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();
  return page;
}

/** Waits until the page's live updates are connected. */
async function live(p: Page) {
  await p.locator("[data-live='connected']").waitFor();
}

test("a viewer's open week shows the owner's new, changed and deleted events without a reload", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = JSON.parse((await api(ana, "POST", "/calendars", { name: "Work" })).body) as { id: string };
  expect((await api(ana, "POST", `/calendars/${work.id}/shares`, { username: "ben", role: "viewer" })).status).toBe(200);
  const p = await openWeek(ben);
  await live(p);
  const grid = p.getByRole("grid");

  const created = await api(ana, "POST", "/events", {
    title: "Standup",
    start: "2026-06-16T09:00:00+02:00",
    end: "2026-06-16T09:30:00+02:00",
    timeZone: ZONE,
    calendarId: work.id,
  });
  expect(created.status).toBe(201);
  const id = JSON.parse(created.body).id as string;
  await expect.poll(() => grid.getByText("Standup").count(), { timeout: 5000 }).toBe(1);

  expect((await api(ana, "PATCH", `/events/${id}`, { title: "Standup (moved)" })).status).toBe(200);
  await expect.poll(() => grid.getByText("Standup (moved)").count(), { timeout: 5000 }).toBe(1);

  expect((await api(ana, "DELETE", `/events/${id}`)).status).toBe(204);
  await expect.poll(() => grid.getByText("Standup").count(), { timeout: 5000 }).toBe(0);
});

test("the sidebar follows a calendar being shared, renamed and unshared", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = JSON.parse((await api(ana, "POST", "/calendars", { name: "Work" })).body) as { id: string };
  const p = await openWeek(ben);
  await live(p);
  const sidebar = p.getByRole("navigation", { name: "Calendars" });

  expect((await api(ana, "POST", `/calendars/${work.id}/shares`, { username: "ben", role: "viewer" })).status).toBe(200);
  await expect.poll(() => sidebar.getByText("Work", { exact: true }).count(), { timeout: 5000 }).toBe(1);

  expect((await api(ana, "PATCH", `/calendars/${work.id}`, { name: "Office" })).status).toBe(200);
  await expect.poll(() => sidebar.getByText("Office", { exact: true }).count(), { timeout: 5000 }).toBe(1);

  expect((await api(ana, "DELETE", `/calendars/${work.id}/shares/${ben.sub}`)).status).toBe(204);
  await expect.poll(() => sidebar.getByText("Office", { exact: true }).count(), { timeout: 5000 }).toBe(0);
});

test("a page whose session ended goes back through sign-in", async () => {
  const ana = await signedIn("ana");
  const p = await openWeek(ana);
  await live(p);

  // Signed out from another tab of the same browser.
  // The service worker makes /auth/ requests itself: watch the whole context.
  const signingIn = p.context().waitForEvent("request", { predicate: (r) => new URL(r.url()).pathname === "/auth/sign-in", timeout: 10_000 });
  await ana.browser.post(`${calendar.config.appUrl}/auth/sign-out`, {}, { follow: false });

  await signingIn;
});

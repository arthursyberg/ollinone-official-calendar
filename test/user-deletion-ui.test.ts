import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// What a deleted User leaves behind, in a real browser: "deleted user".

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

async function calendarIds(person: Person): Promise<string[]> {
  return JSON.parse((await api(person, "GET", "/calendars")).body).calendars.map((c: { id: string }) => c.id);
}

async function createEvent(person: Person, calendarId: string, title: string, day = 16) {
  const res = await api(person, "POST", "/events", {
    title,
    start: `2026-06-${day}T10:00:00+02:00`,
    end: `2026-06-${day}T11:00:00+02:00`,
    timeZone: ZONE,
    calendarId,
  });
  expect(res.status).toBe(201);
}

async function share(owner: Person, calendarId: string, username: string, role: string) {
  expect((await api(owner, "POST", `/calendars/${calendarId}/shares`, { username, role })).status).toBe(200);
}

async function erase(person: Person) {
  hub.deleteUser(person.sub);
  expect((await hub.sendNotice(calendar, { type: "user.deleted", subject: person.sub })).status).toBe(204);
}

async function openWeek(person: Person): Promise<Page> {
  ({ page } = await openPage(chromium, calendar, { signedIn: person.browser, timezoneId: ZONE }));
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();
  return page;
}

function sidebar(p: Page): Locator {
  return p.getByRole("navigation", { name: "Calendars" });
}

test("a viewer of a deleted User's calendar sees it owned and its events created by deleted user", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const res = await api(ana, "POST", "/calendars", { name: "Work" });
  const work = JSON.parse(res.body) as { id: string };
  await createEvent(ana, work.id, "Review");
  await share(ana, work.id, "ben", "viewer");
  await erase(ana);
  const p = await openWeek(ben);

  const entry = sidebar(p).getByRole("listitem").filter({ hasText: "Work" });
  await expect.poll(() => entry.textContent()).toMatch(/deleted user/);
  await p.getByRole("button", { name: /^Review/ }).click();
  const details = p.getByRole("dialog", { name: "Review" });
  await details.waitFor();
  expect(await details.textContent()).toMatch(/Created by deleted user/);
  expect(await details.textContent()).toMatch(/Work \(deleted user\)/);
  await details.getByRole("button", { name: "Close" }).click();

  await sidebar(p).getByRole("button", { name: "Settings for Work" }).click();
  const dialog = p.getByRole("dialog", { name: "Calendar settings" });
  expect(await dialog.textContent()).toMatch(/Shared with you by deleted user/);
  await dialog.getByRole("button", { name: "Leave" }).click();
  const confirm = p.getByRole("alertdialog", { name: "Leave Work?" });
  expect(await confirm.textContent()).toMatch(/Nobody can share it with you again/);
});

test("an event a deleted User made in my calendar says so when I open it", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const [bens] = await calendarIds(ben);
  await share(ben, bens!, "ana", "editor");
  await createEvent(ana, bens!, "Planning");
  await createEvent(ben, bens!, "Mine", 17);
  await erase(ana);
  const p = await openWeek(ben);

  await p.getByRole("button", { name: /^Planning/ }).click();
  const dialog = p.getByRole("dialog");
  await dialog.waitFor();
  expect(await dialog.textContent()).toMatch(/Created by deleted user/);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Their own events don't say who made them.
  await p.getByRole("button", { name: /^Mine/ }).click();
  await dialog.waitFor();
  expect(await dialog.textContent()).not.toMatch(/Created by/);
});

import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Sharing, in a real browser.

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
  // The views show the User's zone; here it matches the browser's.
  await browser.json("PATCH", `${calendar.config.appUrl}/api/me`, { timeZone: ZONE });
  return { sub, browser };
}

async function api(person: Person, method: string, path: string, body?: unknown) {
  return person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function createCalendar(person: Person, body: Record<string, unknown>) {
  const res = await api(person, "POST", "/calendars", body);
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as { id: string };
}

async function createEvent(person: Person, calendarId: string, fields: Record<string, unknown> = {}) {
  const res = await api(person, "POST", "/events", {
    title: "Review",
    start: "2026-06-16T10:00:00+02:00",
    end: "2026-06-16T11:00:00+02:00",
    timeZone: ZONE,
    calendarId,
    ...fields,
  });
  expect(res.status).toBe(201);
}

async function share(owner: Person, calendarId: string, username: string, role: string) {
  expect((await api(owner, "POST", `/calendars/${calendarId}/shares`, { username, role })).status).toBe(200);
}

async function shares(owner: Person, calendarId: string) {
  return JSON.parse((await api(owner, "GET", `/calendars/${calendarId}/shares`)).body).shares as { username: string; role: string }[];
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

test("the owner shares a calendar from its settings, finding people as they type", async () => {
  const ana = await signedIn("ana");
  await signedIn("ben");
  await signedIn("benedikt");
  hub.addUser("dora"); // never opened Calendar
  const work = await createCalendar(ana, { name: "Work" });
  const p = await openWeek(ana);

  await sidebar(p).getByRole("button", { name: "Settings for Work" }).click();
  const dialog = p.getByRole("dialog", { name: "Calendar settings" });
  const person = dialog.getByRole("combobox", { name: "Share with" });
  await person.fill("be");
  const suggestions = dialog.getByRole("listbox");
  await expect.poll(() => suggestions.getByRole("option").allTextContents()).toEqual(["ben", "benedikt"]);
  await suggestions.getByRole("option", { name: "ben", exact: true }).click();
  expect(await person.inputValue()).toBe("ben");
  await dialog.getByLabel("Permission").selectOption("viewer");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();

  await expect.poll(() => shares(ana, work.id)).toEqual([{ sub: expect.any(String), username: "ben", role: "viewer" }]);
  const role = dialog.getByLabel("Role for ben");
  await expect.poll(() => role.inputValue()).toBe("viewer");

  await role.selectOption("editor");
  await expect.poll(async () => (await shares(ana, work.id))[0]?.role).toBe("editor");

  // Someone who has never opened Calendar can't be found, and the dialog says why.
  await person.fill("dora");
  await dialog.getByRole("button", { name: "Share", exact: true }).click();
  await expect.poll(() => dialog.getByRole("alert").textContent()).toMatch(/dora must open Calendar once/);

  await dialog.getByRole("button", { name: "Stop sharing with ben" }).click();
  await expect.poll(() => shares(ana, work.id)).toEqual([]);
});

test("a shared calendar shows its owner; the recipient picks a color and leaves it", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = await createCalendar(ana, { name: "Work", color: "#0b8043" });
  await createEvent(ana, work.id);
  await share(ana, work.id, "ben", "viewer");
  const p = await openWeek(ben);

  const entry = sidebar(p).getByRole("listitem").filter({ hasText: "Work" });
  await expect.poll(() => entry.textContent()).toMatch(/ana/);
  await sidebar(p).getByRole("button", { name: "Settings for Work" }).click();
  const dialog = p.getByRole("dialog", { name: "Calendar settings" });
  expect(await dialog.textContent()).toMatch(/Shared with you by ana/);
  // Only the owner renames it.
  expect(await dialog.getByLabel("Name").count()).toBe(0);
  await dialog.getByRole("radio", { name: "#8e24aa" }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(() => p.getByRole("button", { name: /^Review/ }).getAttribute("style"))
    .toMatch(/background: rgb\(142, 36, 170\)/);

  await sidebar(p).getByRole("button", { name: "Settings for Work" }).click();
  await p.getByRole("dialog", { name: "Calendar settings" }).getByRole("button", { name: "Leave" }).click();
  const confirm = p.getByRole("alertdialog", { name: "Leave Work?" });
  await confirm.getByRole("button", { name: "Leave calendar" }).click();

  await expect.poll(() => sidebar(p).getByRole("checkbox").count()).toBe(1);
  await expect.poll(() => p.getByRole("button", { name: /^Review/ }).count()).toBe(0);
  expect(await shares(ana, work.id)).toEqual([]);
});

test("a viewer sees event details read-only, and private events only as busy", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const work = await createCalendar(ana, { name: "Work" });
  await createEvent(ana, work.id, { description: "Agenda" });
  await createEvent(ana, work.id, { title: "Doctor", visibility: "private", start: "2026-06-17T10:00:00+02:00", end: "2026-06-17T11:00:00+02:00" });
  await share(ana, work.id, "ben", "viewer");
  const p = await openWeek(ben);

  const busy = p.getByRole("img", { name: /^Busy, 10:00/ });
  await busy.waitFor();
  expect(await p.getByText("Doctor").count()).toBe(0);

  await p.getByRole("button", { name: /^Review/ }).click();
  const details = p.getByRole("dialog", { name: "Review" });
  await details.waitFor();
  expect(await details.textContent()).toMatch(/Agenda/);
  expect(await details.getByRole("button", { name: "Save" }).count()).toBe(0);
  expect(await details.getByRole("button", { name: "Delete" }).count()).toBe(0);
});

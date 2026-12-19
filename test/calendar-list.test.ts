import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// The sidebar's list of calendars, in a real browser.

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let ana: Browser;
let page: Page;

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
  hub.addUser("ana");
  ana = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
  ({ page } = await openPage(chromium, calendar, { signedIn: ana, timezoneId: ZONE }));
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

interface CalendarJson {
  id: string;
  name: string;
  color: string;
  description: string;
  isDefault: boolean;
  hidden: boolean;
}

async function api(method: string, path: string, body?: unknown) {
  return ana.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function calendars() {
  return JSON.parse((await api("GET", "/calendars")).body).calendars as CalendarJson[];
}

async function createCalendar(body: Record<string, unknown>) {
  const res = await api("POST", "/calendars", body);
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as CalendarJson;
}

async function createEvent(title: string, calendarId?: string) {
  const res = await api("POST", "/events", {
    title,
    start: "2026-06-16T10:00:00+02:00",
    end: "2026-06-16T11:00:00+02:00",
    timeZone: ZONE,
    ...(calendarId ? { calendarId } : {}),
  });
  expect(res.status).toBe(201);
}

async function openWeek() {
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();
}

function sidebar(): Locator {
  return page.getByRole("navigation", { name: "Calendars" });
}

function eventBlock(title: string): Locator {
  return page.getByRole("button", { name: new RegExp(`^${title}`) });
}

async function sidebarNames() {
  return sidebar().getByRole("checkbox").evaluateAll((boxes) => boxes.map((b) => b.getAttribute("aria-label")));
}

test("the sidebar lists the User's calendars in their order, and a new one can be added", async () => {
  await createCalendar({ name: "Work" });
  await openWeek();

  await expect.poll(sidebarNames).toEqual(["ana", "Work"]);

  await sidebar().getByRole("button", { name: "New calendar" }).click();
  const dialog = page.getByRole("dialog", { name: "New calendar" });
  await dialog.getByLabel("Name").fill("Gym");
  await dialog.getByLabel("Description").fill("Mornings");
  await dialog.getByRole("radio", { name: "#d50000" }).check();
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect.poll(sidebarNames).toEqual(["ana", "Work", "Gym"]);
  expect((await calendars())[2]).toMatchObject({ name: "Gym", description: "Mornings", color: "#d50000", isDefault: false });
});

test("unticking a calendar hides its events, and ticking it shows them again", async () => {
  const work = await createCalendar({ name: "Work" });
  await createEvent("Review", work.id);
  await createEvent("Dentist");
  await openWeek();
  await eventBlock("Review").waitFor();

  await sidebar().getByRole("checkbox", { name: "Work" }).uncheck();

  await expect.poll(() => eventBlock("Review").count()).toBe(0);
  expect(await eventBlock("Dentist").count()).toBe(1);
  await expect.poll(async () => (await calendars())[1]!.hidden).toBe(true);

  // It stays hidden after a reload.
  await openWeek();
  await eventBlock("Dentist").waitFor();
  expect(await eventBlock("Review").count()).toBe(0);
  expect(await sidebar().getByRole("checkbox", { name: "Work" }).isChecked()).toBe(false);

  await sidebar().getByRole("checkbox", { name: "Work" }).check();
  await eventBlock("Review").waitFor();
  await expect.poll(async () => (await calendars())[1]!.hidden).toBe(false);
});

test("a calendar's settings rename, recolor, describe it and make it the default for new events", async () => {
  const work = await createCalendar({ name: "Work" });
  await createEvent("Review", work.id);
  await openWeek();

  await sidebar().getByRole("button", { name: "Settings for Work" }).click();
  const dialog = page.getByRole("dialog", { name: "Calendar settings" });
  expect(await dialog.getByLabel("Name").inputValue()).toBe("Work");
  await dialog.getByLabel("Name").fill("Office");
  await dialog.getByLabel("Description").fill("9 to 5");
  await dialog.getByRole("radio", { name: "#8e24aa" }).check();
  await dialog.getByLabel("Default for new events").check();
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect.poll(sidebarNames).toEqual(["ana", "Office"]);
  expect((await calendars())[1]).toMatchObject({ name: "Office", description: "9 to 5", color: "#8e24aa", isDefault: true });
  // Its events take the new color.
  await expect
    .poll(() => eventBlock("Review").getAttribute("style"))
    .toMatch(/background: rgb\(142, 36, 170\)/);

  // A new event made in the grid lands in the new default.
  await page.getByRole("grid").waitFor();
  const column = (await page.locator('[data-date="2026-06-18"]').boundingBox())!;
  await page.mouse.click(column.x + column.width / 2, column.y + column.height * (14 / 24) + 2);
  const create = page.getByRole("dialog", { name: "New event" });
  await create.getByLabel("Title").fill("Planning");
  await create.getByRole("button", { name: "Save" }).click();
  await eventBlock("Planning").waitFor();
  const occurrences = JSON.parse(
    (await api("GET", `/occurrences?${new URLSearchParams({ start: "2026-06-15T00:00:00Z", end: "2026-06-22T00:00:00Z", timeZone: ZONE })}`)).body,
  ).occurrences as { title: string; calendarId: string }[];
  expect(occurrences.find((o) => o.title === "Planning")?.calendarId).toBe(work.id);
});

test("calendars move up and down in the sidebar", async () => {
  await createCalendar({ name: "Work" });
  await createCalendar({ name: "Gym" });
  await openWeek();
  await expect.poll(sidebarNames).toEqual(["ana", "Work", "Gym"]);

  await sidebar().getByRole("button", { name: "Move Gym up" }).click();
  await expect.poll(sidebarNames).toEqual(["ana", "Gym", "Work"]);
  await sidebar().getByRole("button", { name: "Move ana down" }).click();
  await expect.poll(sidebarNames).toEqual(["Gym", "ana", "Work"]);

  await expect.poll(async () => (await calendars()).map((c) => c.name)).toEqual(["Gym", "ana", "Work"]);
});

test("deleting a calendar asks first, then removes it with its events", async () => {
  const work = await createCalendar({ name: "Work" });
  await createEvent("Review", work.id);
  await openWeek();
  await eventBlock("Review").waitFor();

  await sidebar().getByRole("button", { name: "Settings for Work" }).click();
  const settings = page.getByRole("dialog", { name: "Calendar settings" });
  await settings.getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Delete Work?" });
  await confirm.waitFor();
  expect(await confirm.textContent()).toMatch(/all its events/);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  // Back in the settings, nothing deleted.
  await expect.poll(() => confirm.count()).toBe(0);
  expect(await settings.isVisible()).toBe(true);
  expect((await calendars()).map((c) => c.name)).toEqual(["ana", "Work"]);

  await settings.getByRole("button", { name: "Delete" }).click();
  await confirm.getByRole("button", { name: "Delete calendar" }).click();

  await expect.poll(sidebarNames).toEqual(["ana"]);
  await expect.poll(() => eventBlock("Review").count()).toBe(0);
  expect((await calendars()).map((c) => c.name)).toEqual(["ana"]);
});

test("the default calendar can't be deleted, and the settings say why", async () => {
  await openWeek();

  await sidebar().getByRole("button", { name: "Settings for ana" }).click();
  const dialog = page.getByRole("dialog", { name: "Calendar settings" });

  expect(await dialog.getByRole("button", { name: "Delete" }).isDisabled()).toBe(true);
  expect(await dialog.textContent()).toMatch(/make another calendar the default/i);
});

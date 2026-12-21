import type { Browser as Chromium, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Out of office and focus time, in a real browser.

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
const pages: Page[] = [];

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
  for (const p of pages.splice(0)) await p.context().close();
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
  await browser.json("PATCH", `${calendar.config.appUrl}/api/me`, { timeZone: ZONE });
  return { sub, browser };
}

async function api(person: Person, method: string, path: string, body?: unknown) {
  const res = await person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
  expect(res.status, `${method} ${path}: ${res.body}`).toBeLessThan(300);
  return res.body ? JSON.parse(res.body) : null;
}

async function openWeek(person: Person): Promise<Page> {
  const { page } = await openPage(chromium, calendar, { signedIn: person.browser, timezoneId: ZONE });
  pages.push(page);
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();
  return page;
}

async function occurrences(person: Person) {
  const { occurrences } = await api(person, "GET", `/occurrences?start=2026-06-15T00:00:00Z&end=2026-06-22T00:00:00Z&timeZone=${ZONE}`);
  return occurrences as { eventId: string; title: string; kind: string; showAs: string }[];
}

test("the User marks a day out of office with a message from the event dialog, and an invitation that day is declined with it", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const page = await openWeek(ana);

  await page.keyboard.press("c");
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Title").fill("Vacation");
  await dialog.getByLabel("Type").selectOption({ label: "Out of office" });
  // Out of office is always busy and has no guests.
  expect(await dialog.getByLabel("Show as").count()).toBe(0);
  expect(await dialog.getByRole("combobox", { name: "Invite" }).count()).toBe(0);
  await dialog.getByLabel("All day").check();
  await dialog.getByLabel("Start", { exact: true }).fill("2026-06-17");
  await dialog.getByLabel("End", { exact: true }).fill("2026-06-17");
  await dialog.getByLabel("Decline message").fill("Away today, back Thursday.");
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect.poll(async () => (await occurrences(ana)).map((o) => [o.title, o.kind, o.showAs])).toEqual([["Vacation", "outOfOffice", "busy"]]);
  // The view says what it is.
  await expect.poll(() => page.getByRole("button", { name: /^Vacation.*Out of office/ }).count()).toBe(1);

  const planning = await api(ben, "POST", "/events", {
    title: "Planning",
    start: "2026-06-17T10:00:00+02:00",
    end: "2026-06-17T11:00:00+02:00",
    timeZone: ZONE,
    guests: ["ana"],
  });
  // Ben sees Ana declined, with her message.
  const bens = await openWeek(ben);
  await bens.getByRole("button", { name: /^Planning/ }).click();
  const edit = bens.getByRole("dialog", { name: "Edit event" });
  await expect.poll(() => edit.getByRole("list", { name: "Guest list" }).textContent()).toMatch(/ana.*No.*Away today, back Thursday\./);
  expect(planning.guests[0].response).toBe("declined");
});

test("the User blocks focus time that silences notifications", async () => {
  const ana = await signedIn("ana");
  const page = await openWeek(ana);

  await page.keyboard.press("c");
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Title").fill("Deep work");
  await dialog.getByLabel("Type").selectOption({ label: "Focus time" });
  await dialog.getByLabel("Start", { exact: true }).fill("2026-06-16T13:00");
  await dialog.getByLabel("End", { exact: true }).fill("2026-06-16T15:00");
  await dialog.getByLabel("Silence notifications").check();
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect.poll(async () => (await occurrences(ana)).map((o) => [o.title, o.kind])).toEqual([["Deep work", "focusTime"]]);
  const { eventId } = (await occurrences(ana))[0]!;
  expect(await api(ana, "GET", `/events/${eventId}`)).toMatchObject({ kind: "focusTime", silenceNotifications: true, showAs: "busy" });
  await expect.poll(() => page.getByRole("button", { name: /^Deep work.*Focus time/ }).count()).toBe(1);

  // Reopened, the dialog shows what was chosen.
  await page.getByRole("button", { name: /^Deep work/ }).click();
  const edit = page.getByRole("dialog", { name: "Edit event" });
  expect(await edit.getByLabel("Type").inputValue()).toBe("focusTime");
  expect(await edit.getByLabel("Silence notifications").isChecked()).toBe(true);
});

test("on a calendar shared with them, the User can only make ordinary events", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const { calendars } = await api(ana, "GET", "/calendars");
  const anas = calendars.find((c: { isDefault: boolean }) => c.isDefault).id;
  await api(ana, "POST", `/calendars/${anas}/shares`, { username: "ben", role: "editor" });

  const page = await openWeek(ben);
  await page.keyboard.press("c");
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Type").waitFor();
  await dialog.getByLabel("Calendar").selectOption({ value: anas });
  expect(await dialog.getByLabel("Type").count()).toBe(0);
});

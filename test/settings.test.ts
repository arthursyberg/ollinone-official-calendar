import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// The User's view settings: week start, weekends, working hours, a second
// time zone and the custom view's length.

let hub: StandInHub;
let calendar: RunningCalendar;

beforeEach(async () => {
  hub = await startStandInHub();
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
});

const DEFAULTS = {
  weekStart: 1,
  showWeekends: true,
  workingHours: { start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5] },
  secondTimeZone: null,
  customDays: 4,
  shareFreeBusy: true,
};

async function signedIn(username: string): Promise<{ sub: string; browser: Browser }> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, browser };
}

async function settings(browser: Browser) {
  const res = await browser.json("GET", `${calendar.config.appUrl}/api/settings`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body);
}

function patch(browser: Browser, body: unknown) {
  return browser.json("PATCH", `${calendar.config.appUrl}/api/settings`, body);
}

test("a new User has the default view settings", async () => {
  const { browser } = await signedIn("ana");

  expect(await settings(browser)).toEqual(DEFAULTS);
});

test("a User changes their settings, and only what they send changes", async () => {
  const { browser } = await signedIn("ana");

  const res = await patch(browser, { weekStart: 0, showWeekends: false, secondTimeZone: "america/new_york" });
  expect(res.status).toBe(200);
  const changed = { ...DEFAULTS, weekStart: 0, showWeekends: false, secondTimeZone: "America/New_York" };
  expect(JSON.parse(res.body)).toEqual(changed);
  expect(await settings(browser)).toEqual(changed);

  await patch(browser, { workingHours: { start: "08:30", end: "16:00", days: [0, 1, 2, 3, 4] }, customDays: 3 });
  expect(await settings(browser)).toEqual({
    ...changed,
    workingHours: { start: "08:30", end: "16:00", days: [0, 1, 2, 3, 4] },
    customDays: 3,
  });

  await patch(browser, { secondTimeZone: null });
  expect((await settings(browser)).secondTimeZone).toBeNull();
});

test("invalid settings are refused and change nothing", async () => {
  const { browser } = await signedIn("ana");

  for (const body of [
    undefined,
    [],
    { weekStart: 7 },
    { weekStart: 1.5 },
    { showWeekends: "no" },
    { secondTimeZone: "Mars/Olympus" },
    { secondTimeZone: "+02:00" },
    { customDays: 1 },
    { customDays: 15 },
    { workingHours: { start: "17:00", end: "09:00", days: [1] } },
    { workingHours: { start: "9:00", end: "17:00", days: [1] } },
    { workingHours: { start: "09:00", end: "24:01", days: [1] } },
    { workingHours: { start: "09:00", end: "17:00", days: [7] } },
    { workingHours: { start: "09:00", end: "17:00" } },
    { weekStart: 0, customDays: 99 },
  ]) {
    const res = await patch(browser, body);
    expect(res.status, JSON.stringify(body)).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_settings" });
  }
  expect(await settings(browser)).toEqual(DEFAULTS);
});

test("working hours may end at midnight, and days are kept sorted and unique", async () => {
  const { browser } = await signedIn("ana");

  await patch(browser, { workingHours: { start: "18:00", end: "24:00", days: [5, 1, 5, 3] } });

  expect((await settings(browser)).workingHours).toEqual({ start: "18:00", end: "24:00", days: [1, 3, 5] });
});

test("each User has their own settings", async () => {
  const { browser: ana } = await signedIn("ana");
  const { browser: ben } = await signedIn("ben");

  await patch(ana, { weekStart: 6 });

  expect((await settings(ana)).weekStart).toBe(6);
  expect(await settings(ben)).toEqual(DEFAULTS);
});

test("settings need a session", async () => {
  const res = await calendar.browser().json("GET", `${calendar.config.appUrl}/api/settings`);
  expect(res.status).toBe(401);
});

test("User Deletion erases the User's settings", async () => {
  const { sub, browser } = await signedIn("ana");
  await patch(browser, { weekStart: 0, secondTimeZone: "Asia/Tokyo" });

  hub.deleteUser(sub);
  expect((await hub.sendNotice(calendar, { type: "user.deleted", subject: sub })).status).toBe(204);

  hub.restoreUser(sub, "ana");
  const again = calendar.browser();
  await signIn(calendar, hub, again, "ana");
  expect(await settings(again)).toEqual(DEFAULTS);
});

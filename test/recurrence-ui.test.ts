import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Repeating events in a real browser: choosing how an event repeats, and
// changing or deleting one, following or all occurrences.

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

function api(method: string, path: string, body?: unknown) {
  return ana.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function createEvent(event: Record<string, unknown>) {
  const res = await api("POST", "/events", { timeZone: "UTC", ...event });
  expect(res.status, res.body).toBe(201);
  return JSON.parse(res.body) as { id: string };
}

async function occurrences(start = "2026-06-01T00:00:00Z", end = "2026-07-01T00:00:00Z") {
  const range = new URLSearchParams({ start, end, timeZone: "UTC" });
  return JSON.parse((await api("GET", `/occurrences?${range}`)).body).occurrences as { eventId: string; title: string; start: string }[];
}

async function openWeek(date = "2026-06-16") {
  await page.goto(`${calendar.config.appUrl}/?date=${date}`);
  await page.getByRole("grid").waitFor();
}

function day(date: string): Locator {
  return page.locator(`[data-date="${date}"]`);
}

async function yAt(date: string, time: string) {
  await day(date).scrollIntoViewIfNeeded();
  const box = (await day(date).boundingBox())!;
  const [h, m] = time.split(":").map(Number);
  return box.y + (box.height * (h! * 60 + m!)) / (24 * 60);
}

/** The event blocks in one day column. */
function blocksOn(date: string): Locator {
  return day(date).getByRole("button");
}

test("a new event repeats weekly on chosen days, a number of times", async () => {
  await openWeek();
  await page.mouse.click((await day("2026-06-15").boundingBox())!.x + 20, await yAt("2026-06-15", "09:00"));
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Title").fill("Gym");
  await dialog.getByLabel("Repeat", { exact: true }).selectOption("WEEKLY");
  // Monday, the start's day, is already chosen.
  expect(await dialog.getByRole("checkbox", { name: "Monday" }).isChecked()).toBe(true);
  await dialog.getByRole("checkbox", { name: "Wednesday" }).check();
  await dialog.getByLabel("Ends").selectOption("count");
  await dialog.getByLabel("Occurrences").fill("4");
  await dialog.getByText("Weekly on Monday, Wednesday, 4 times").waitFor();
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "hidden" });

  const found = await occurrences();
  expect(found.map((o) => o.start)).toEqual([
    "2026-06-15T09:00:00.000Z",
    "2026-06-17T09:00:00.000Z",
    "2026-06-22T09:00:00.000Z",
    "2026-06-24T09:00:00.000Z",
  ]);
  const event = JSON.parse((await api("GET", `/events/${found[0]!.eventId}`)).body);
  expect(event.rrule).toBe("FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4");
  await expect.poll(() => blocksOn("2026-06-17").count()).toBe(1);
});

test("monthly on a weekday every two months until a date, and a custom rule", async () => {
  await openWeek();
  await page.mouse.click((await day("2026-06-16").boundingBox())!.x + 20, await yAt("2026-06-16", "18:00"));
  const dialog = page.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Title").fill("Book club");
  await dialog.getByLabel("Repeat", { exact: true }).selectOption("MONTHLY");
  await dialog.getByLabel("Every").fill("2");
  await dialog.getByLabel("Monthly on").selectOption("weekday");
  await dialog.getByLabel("Ends").selectOption("until");
  await dialog.getByLabel("Until").fill("2026-12-31");
  await dialog.getByText("Every 2 months on the third Tuesday, until").waitFor();
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "hidden" });

  const [club] = await occurrences();
  expect(JSON.parse((await api("GET", `/events/${club!.eventId}`)).body).rrule).toBe("FREQ=MONTHLY;INTERVAL=2;BYDAY=3TU;UNTIL=20261231");

  await page.mouse.click((await day("2026-06-18").boundingBox())!.x + 20, await yAt("2026-06-18", "18:00"));
  const custom = page.getByRole("dialog", { name: "New event" });
  await custom.getByLabel("Title").fill("Payday");
  await custom.getByLabel("Repeat", { exact: true }).selectOption("custom");
  await custom.getByLabel("RRULE").fill("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1");
  await custom.getByRole("button", { name: "Save" }).click();
  await custom.waitFor({ state: "hidden" });
  const july = await occurrences("2026-07-01T00:00:00Z", "2026-08-01T00:00:00Z");
  expect(july.filter((o) => o.title === "Payday").map((o) => o.start)).toEqual(["2026-07-31T18:00:00.000Z"]);
});

test("changing one occurrence asks which ones, and changes only that one", async () => {
  await createEvent({ title: "Standup", start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z", rrule: "FREQ=DAILY;COUNT=5" });
  await openWeek();

  await blocksOn("2026-06-17").first().click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  expect(await dialog.getByLabel("Start").inputValue()).toBe("2026-06-17T10:00");
  await dialog.getByLabel("Title").fill("Demo");
  await dialog.getByRole("button", { name: "Save" }).click();

  const scope = page.getByRole("dialog", { name: "Edit repeating event" });
  await scope.getByRole("radio", { name: "This event" }).check();
  await scope.getByRole("button", { name: "OK" }).click();
  await dialog.waitFor({ state: "hidden" });

  expect((await occurrences()).map((o) => o.title)).toEqual(["Standup", "Standup", "Demo", "Standup", "Standup"]);
  await expect.poll(() => blocksOn("2026-06-17").first().getAttribute("aria-label")).toMatch(/^Demo/);
});

test("changing the rule from an occurrence offers only this-and-following or all", async () => {
  await createEvent({ title: "Standup", start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z", rrule: "FREQ=DAILY;COUNT=5" });
  await openWeek();

  await blocksOn("2026-06-17").first().click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.getByLabel("Repeat", { exact: true }).selectOption("WEEKLY");
  await dialog.getByRole("button", { name: "Save" }).click();
  const scope = page.getByRole("dialog", { name: "Edit repeating event" });
  await scope.getByRole("radio", { name: "All events" }).waitFor();
  expect(await scope.getByRole("radio", { name: "This event" }).count()).toBe(0);
  await scope.getByRole("radio", { name: "This and following events" }).check();
  await scope.getByRole("button", { name: "OK" }).click();
  await dialog.waitFor({ state: "hidden" });

  // Monday and Tuesday stay daily; from Wednesday it's weekly on Wednesdays.
  expect((await occurrences()).map((o) => o.start.slice(0, 10))).toEqual(["2026-06-15", "2026-06-16", "2026-06-17", "2026-06-24"]);
});

test("deleting asks which occurrences: this and following ends the series", async () => {
  await createEvent({ title: "Standup", start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z", rrule: "FREQ=DAILY" });
  await openWeek();

  await blocksOn("2026-06-18").first().click();
  await page.getByRole("dialog", { name: "Edit event" }).getByRole("button", { name: "Delete" }).click();
  const scope = page.getByRole("dialog", { name: "Delete repeating event" });
  await scope.getByRole("radio", { name: "This and following events" }).check();
  await scope.getByRole("button", { name: "OK" }).click();

  await expect.poll(() => blocksOn("2026-06-18").count()).toBe(0);
  await expect.poll(() => blocksOn("2026-06-17").count()).toBe(1);
  expect((await occurrences()).map((o) => o.start.slice(0, 10))).toEqual(["2026-06-15", "2026-06-16", "2026-06-17"]);
});

test("cancelling the question changes nothing", async () => {
  await createEvent({ title: "Standup", start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z", rrule: "FREQ=DAILY;COUNT=5" });
  await openWeek();

  await blocksOn("2026-06-16").first().click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: "Delete repeating event" }).getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(await occurrences()).toHaveLength(5);
});

const undoButton = () => page.getByRole("status").getByRole("button", { name: "Undo" });

test("dragging one occurrence asks which ones move, and Undo puts the series back", async () => {
  await createEvent({ title: "Standup", start: "2026-06-15T10:00:00Z", end: "2026-06-15T11:00:00Z", rrule: "FREQ=DAILY;COUNT=5" });
  await openWeek();

  // Wednesday's, grabbed in its middle, two hours later.
  const block = blocksOn("2026-06-17").first();
  await block.scrollIntoViewIfNeeded();
  const box = (await day("2026-06-17").boundingBox())!;
  const x = box.x + box.width / 2;
  await page.mouse.move(x, await yAt("2026-06-17", "10:30"));
  await page.mouse.down();
  await page.mouse.move(x, await yAt("2026-06-17", "12:30"), { steps: 12 });
  await page.mouse.up();
  const scope = page.getByRole("dialog", { name: "Edit repeating event" });
  await scope.getByRole("radio", { name: "This event" }).check();
  await scope.getByRole("button", { name: "OK" }).click();

  await expect
    .poll(async () => (await occurrences()).map((o) => o.start.slice(5, 16)))
    .toEqual(["06-15T10:00", "06-16T10:00", "06-17T12:00", "06-18T10:00", "06-19T10:00"]);

  await undoButton().click();
  await expect
    .poll(async () => (await occurrences()).map((o) => o.start.slice(5, 16)))
    .toEqual(["06-15T10:00", "06-16T10:00", "06-17T10:00", "06-18T10:00", "06-19T10:00"]);
});

test("Undo after this-and-following brings back the series as it was, changed occurrences included", async () => {
  const { id } = await createEvent({ title: "Standup", start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z", rrule: "FREQ=DAILY;COUNT=5" });
  const at = new URLSearchParams({ occurrence: "2026-06-19T10:00:00.000Z", scope: "this" });
  expect((await api("PATCH", `/events/${id}?${at}`, { title: "Retro" })).status).toBe(200);
  await openWeek();

  await blocksOn("2026-06-17").first().click();
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.getByLabel("Title").fill("Sync");
  await dialog.getByRole("button", { name: "Save" }).click();
  const scope = page.getByRole("dialog", { name: "Edit repeating event" });
  await scope.getByRole("radio", { name: "This and following events" }).check();
  await scope.getByRole("button", { name: "OK" }).click();
  await dialog.waitFor({ state: "hidden" });
  expect((await occurrences()).map((o) => o.title)).toEqual(["Standup", "Standup", "Sync", "Sync", "Retro"]);

  await undoButton().click();
  await expect.poll(async () => (await occurrences()).map((o) => [o.eventId, o.title])).toEqual([
    [id, "Standup"],
    [id, "Standup"],
    [id, "Standup"],
    [id, "Standup"],
    [id, "Retro"],
  ]);

  // Deleting one occurrence is undone in place too.
  await blocksOn("2026-06-16").first().click();
  await page.getByRole("dialog", { name: "Edit event" }).getByRole("button", { name: "Delete" }).click();
  const remove = page.getByRole("dialog", { name: "Delete repeating event" });
  await remove.getByRole("button", { name: "OK" }).click();
  await expect.poll(async () => (await occurrences()).length).toBe(4);
  await undoButton().click();
  await expect.poll(async () => (await occurrences()).map((o) => o.eventId)).toEqual([id, id, id, id, id]);
});

test("duplicating an occurrence copies the whole series", async () => {
  await createEvent({ title: "Standup", start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z", rrule: "FREQ=DAILY;COUNT=3" });
  await openWeek();

  await blocksOn("2026-06-16").first().click();
  await page.getByRole("dialog", { name: "Edit event" }).getByRole("button", { name: "Duplicate" }).click();
  await expect.poll(async () => (await occurrences()).length).toBe(6);
});

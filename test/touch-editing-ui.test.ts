import type { Browser as Chromium, CDPSession, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { api, eventCreator, ok } from "./harness/people.ts";

// Touch editing in a real browser (`hasTouch: true`):
// - swiping on an event or empty slot scrolls without moving or creating
// - tapping an empty slot starts a new event; tapping an event opens it
// - long-pressing picks an event up (visible sign) so it can be moved or resized
// - repeating events ask for scope and undo works
// - everything a drag does can also be done in the event's dialog

function eventually<T>(fn: () => T | Promise<T>) {
  return expect.poll(fn, { timeout: 15_000, interval: 50 });
}

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let ana: Browser;
let page: Page;
let cdp: CDPSession;

const ZONE = "Europe/Prague"; // UTC+2 in June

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
  await ok(ana, "PATCH", "/me", { timeZone: ZONE });
  ({ page } = await openPage(chromium, calendar, {
    signedIn: ana,
    timezoneId: ZONE,
    context: { hasTouch: true },
  }));
  cdp = await page.context().newCDPSession(page);
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

interface EventJson {
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  location: string;
}

const createEvent = eventCreator<EventJson>({ timeZone: ZONE });

async function readEvent(id: string): Promise<EventJson | null> {
  const res = await api(ana, "GET", `/events/${id}`);
  return res.status === 200 ? JSON.parse(res.body) : null;
}

async function week(): Promise<EventJson[]> {
  const range = new URLSearchParams({ start: "2026-06-15T00:00:00+02:00", end: "2026-06-22T00:00:00+02:00", timeZone: ZONE });
  const res = await api(ana, "GET", `/occurrences?${range}`);
  const occurrences = JSON.parse(res.body).occurrences as (EventJson & { eventId: string })[];
  return occurrences.map(({ eventId, ...o }) => ({ ...o, id: eventId })).sort((a, b) => a.title.localeCompare(b.title));
}

async function openWeek() {
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();
}

function day(date: string): Locator {
  return page.locator(`[data-date="${date}"]`);
}

function eventBlock(title: string): Locator {
  return page.getByRole("button", { name: new RegExp(`^${title},`) });
}

async function yAt(date: string, time: string): Promise<number> {
  const box = (await day(date).boundingBox())!;
  const [h, m] = time.split(":").map(Number);
  return box.y + (box.height * (h! * 60 + m!)) / (24 * 60);
}

async function centerX(date: string): Promise<number> {
  const box = (await day(date).boundingBox())!;
  return box.x + box.width / 2;
}

async function touchStart(x: number, y: number) {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y, id: 1 }],
  });
}

async function touchMove(x: number, y: number, steps = 10, from?: { x: number; y: number }) {
  if (from) {
    for (let i = 1; i <= steps; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{
          x: from.x + ((x - from.x) * i) / steps,
          y: from.y + ((y - from.y) * i) / steps,
          id: 1,
        }],
      });
    }
  } else {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y, id: 1 }],
    });
  }
}

async function touchEnd() {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

test("a swipe starting on an event or an empty slot scrolls, and changes or creates nothing", async () => {
  const { id } = await createEvent(ana, { title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T12:00:00+02:00" });
  await openWeek();
  await eventBlock("Review").waitFor();

  const scroller = page.getByRole("grid");
  const initialScroll = await scroller.evaluate((el) => el.scrollTop);

  // Swipe up starting on the event: should scroll down, not move or open the event.
  await eventBlock("Review").scrollIntoViewIfNeeded();
  const block = (await eventBlock("Review").boundingBox())!;
  const startOnEvent = { x: block.x + block.width / 2, y: block.y + block.height / 2 };
  await touchStart(startOnEvent.x, startOnEvent.y);
  await touchMove(startOnEvent.x, startOnEvent.y - 160, 12, startOnEvent);
  await touchEnd();

  await eventually(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(initialScroll + 50);
  expect(await readEvent(id)).toMatchObject({ start: "2026-06-16T08:00:00.000Z", end: "2026-06-16T10:00:00.000Z" });
  expect(await page.getByRole("dialog").count()).toBe(0);

  // Swipe down starting on an empty slot: should scroll up, not create an event.
  const afterEventSwipe = await scroller.evaluate((el) => el.scrollTop);
  const emptyX = await centerX("2026-06-18");
  const emptyY = (await yAt("2026-06-18", "14:00")) + 10;
  await touchStart(emptyX, emptyY);
  await touchMove(emptyX, emptyY + 140, 12, { x: emptyX, y: emptyY });
  await touchEnd();

  await eventually(() => scroller.evaluate((el) => el.scrollTop)).toBeLessThan(afterEventSwipe - 40);
  expect((await week()).length).toBe(1);
  expect(await page.getByRole("dialog").count()).toBe(0);
});

test("a tap on an empty slot starts a new event there, and a tap on an event opens it", async () => {
  await createEvent(ana, { title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00" });
  await openWeek();
  await eventBlock("Review").waitFor();

  // Tap on an event opens it.
  const block = (await eventBlock("Review").boundingBox())!;
  await page.touchscreen.tap(block.x + block.width / 2, block.y + block.height / 2);
  const editDialog = page.getByRole("dialog", { name: "Edit event" });
  await editDialog.waitFor();
  await editDialog.getByRole("button", { name: "Cancel" }).click();

  // Tap on an empty slot starts a new event at that day and time.
  const slotX = await centerX("2026-06-18");
  const slotY = (await yAt("2026-06-18", "14:00")) + 6;
  await page.touchscreen.tap(slotX, slotY);
  const newDialog = page.getByRole("dialog", { name: "New event" });
  await newDialog.waitFor();
  await newDialog.getByLabel("Title").fill("Dentist");
  await newDialog.getByRole("button", { name: "Save" }).click();

  await eventually(async () => (await week()).find((e) => e.title === "Dentist")?.start).toBe("2026-06-18T12:00:00.000Z");
});

test("after a long press an event shows it is picked up and can be moved to another day and time", async () => {
  const { id } = await createEvent(ana, { title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:30:00+02:00" });
  await openWeek();
  await eventBlock("Review").waitFor();
  await eventBlock("Review").scrollIntoViewIfNeeded();

  const offset = 6;
  const from = { x: await centerX("2026-06-16"), y: (await yAt("2026-06-16", "10:00")) + offset };
  const to = { x: await centerX("2026-06-18"), y: (await yAt("2026-06-18", "13:15")) + offset };

  await touchStart(from.x, from.y);
  await eventually(() => eventBlock("Review").getAttribute("data-picked-up")).toBe("");
  await touchMove(to.x, to.y, 12, from);
  await touchEnd();

  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-18T11:15:00.000Z");
  expect(await readEvent(id)).toMatchObject({ end: "2026-06-18T12:45:00.000Z" });
  await eventually(() => eventBlock("Review").getAttribute("data-picked-up")).toBeNull();
  expect(await page.getByRole("dialog").count()).toBe(0);
});

test("after a long press an all-day event shows a preview in the all-day row and moves to another day", async () => {
  const { id } = await createEvent(ana, { title: "Offsite", allDay: true, start: "2026-06-16", end: "2026-06-17" });
  await openWeek();
  const bar = eventBlock("Offsite");
  await bar.waitFor();

  const barBox = (await bar.boundingBox())!;
  const from = { x: barBox.x + barBox.width / 2, y: barBox.y + barBox.height / 2 };
  const to = { x: await centerX("2026-06-18"), y: from.y };

  await touchStart(from.x, from.y);
  await eventually(() => bar.getAttribute("data-picked-up")).toBe("");
  await touchMove(to.x, to.y, 12, from);

  const preview = page.locator(".all-day [data-preview]");
  await preview.waitFor({ state: "visible" });
  const previewBox = (await preview.boundingBox())!;
  const targetDayBox = (await day("2026-06-18").boundingBox())!;
  expect(previewBox.x + previewBox.width / 2).toBeGreaterThanOrEqual(targetDayBox.x);
  expect(previewBox.x + previewBox.width / 2).toBeLessThanOrEqual(targetDayBox.x + targetDayBox.width);

  await touchEnd();
  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-18");
  expect(await readEvent(id)).toMatchObject({ end: "2026-06-19" });
});

test("after a long press on its bottom edge an event can be resized", async () => {
  const { id } = await createEvent(ana, { title: "Workshop", start: "2026-06-17T09:00:00+02:00", end: "2026-06-17T10:00:00+02:00" });
  await openWeek();
  await eventBlock("Workshop").waitFor();
  await eventBlock("Workshop").scrollIntoViewIfNeeded();

  const block = (await eventBlock("Workshop").boundingBox())!;
  const x = block.x + block.width / 2;
  const from = { x, y: block.y + block.height - 2 };
  const to = { x, y: (await yAt("2026-06-17", "11:30")) - 2 };

  await touchStart(from.x, from.y);
  await eventually(() => eventBlock("Workshop").getAttribute("data-picked-up")).toBe("");
  await touchMove(to.x, to.y, 12, from);
  await touchEnd();

  await eventually(async () => (await readEvent(id))?.end).toBe("2026-06-17T09:30:00.000Z");
  expect(await readEvent(id)).toMatchObject({ start: "2026-06-17T07:00:00.000Z" });
});

function undoButton(): Locator {
  return page.getByRole("status").getByRole("button", { name: "Undo" });
}

test("undo puts a touch-moved event back", async () => {
  const { id } = await createEvent(ana, { title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:30:00+02:00" });
  await openWeek();
  await eventBlock("Review").waitFor();
  await eventBlock("Review").scrollIntoViewIfNeeded();

  const offset = 6;
  const from = { x: await centerX("2026-06-16"), y: (await yAt("2026-06-16", "10:00")) + offset };
  const to = { x: await centerX("2026-06-18"), y: (await yAt("2026-06-18", "13:15")) + offset };
  await touchStart(from.x, from.y);
  await eventually(() => eventBlock("Review").getAttribute("data-picked-up")).toBe("");
  await touchMove(to.x, to.y, 12, from);
  await touchEnd();
  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-18T11:15:00.000Z");

  const box = (await undoButton().boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);

  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-16T08:00:00.000Z");
  expect(await readEvent(id)).toMatchObject({ end: "2026-06-16T09:30:00.000Z" });
});

test("dropping a repeating event by touch asks for the scope, and undo works", async () => {
  const { id } = await createEvent(ana, {
    title: "Stand-up",
    start: "2026-06-15T09:00:00+02:00",
    end: "2026-06-15T09:30:00+02:00",
    rrule: "FREQ=DAILY;COUNT=3",
  });
  await openWeek();
  await eventBlock("Stand-up").first().waitFor();
  await eventBlock("Stand-up").first().scrollIntoViewIfNeeded();

  const offset = 6;
  const from = { x: await centerX("2026-06-16"), y: (await yAt("2026-06-16", "09:00")) + offset };
  const to = { x: await centerX("2026-06-16"), y: (await yAt("2026-06-16", "11:00")) + offset };

  await touchStart(from.x, from.y);
  await eventually(() => eventBlock("Stand-up").nth(1).getAttribute("data-picked-up")).toBe("");
  await touchMove(to.x, to.y, 12, from);
  await touchEnd();

  const scopeDialog = page.getByRole("dialog", { name: "Edit repeating event" });
  await scopeDialog.waitFor();
  await scopeDialog.getByRole("radio", { name: "This event" }).check();
  await scopeDialog.getByRole("button", { name: "OK" }).click();

  await eventually(async () => (await week()).find((e) => e.start === "2026-06-16T09:00:00.000Z")).toBeTruthy();

  const box = (await undoButton().boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);

  await eventually(async () => (await week()).filter((e) => e.id === id).map((e) => e.start).sort()).toEqual([
    "2026-06-15T07:00:00.000Z",
    "2026-06-16T07:00:00.000Z",
    "2026-06-17T07:00:00.000Z",
  ]);
});

test("in the month view, a long press moves an event to another day", async () => {
  const { id } = await createEvent(ana, { title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:30:00+02:00" });
  await page.goto(`${calendar.config.appUrl}/?view=month&date=2026-06-16`);
  const chip = eventBlock("Review");
  await chip.waitFor();
  const fromBox = (await chip.boundingBox())!;
  const target = (await day("2026-06-25").boundingBox())!;
  const from = { x: fromBox.x + fromBox.width / 2, y: fromBox.y + fromBox.height / 2 };
  const to = { x: target.x + target.width / 2, y: target.y + target.height - 8 };

  await touchStart(from.x, from.y);
  await eventually(() => chip.getAttribute("data-picked-up")).toBe("");
  await touchMove(to.x, to.y, 12, from);
  await touchEnd();

  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-25T08:00:00.000Z");
  expect(await readEvent(id)).toMatchObject({ end: "2026-06-25T09:30:00.000Z" });
});

test("an event's dialog can move and resize it by touch", async () => {
  const { id } = await createEvent(ana, { title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00" });
  await openWeek();
  await eventBlock("Review").waitFor();

  const block = (await eventBlock("Review").boundingBox())!;
  await page.touchscreen.tap(block.x + block.width / 2, block.y + block.height / 2);
  const dialog = page.getByRole("dialog", { name: "Edit event" });
  await dialog.waitFor();

  await dialog.getByLabel("Start", { exact: true }).fill("2026-06-18T13:15");
  await dialog.getByLabel("End", { exact: true }).fill("2026-06-18T15:00");
  await dialog.getByRole("button", { name: "Save" }).click();

  await eventually(async () => (await readEvent(id))?.start).toBe("2026-06-18T11:15:00.000Z");
  expect(await readEvent(id)).toMatchObject({ end: "2026-06-18T13:00:00.000Z" });
});

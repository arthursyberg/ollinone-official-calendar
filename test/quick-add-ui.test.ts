import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Quick add in the browser app: type a line, see the preview, then add it
// or open it in the event dialog.

const NOW = "2026-06-15T09:00:00Z"; // a Monday

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let ben: Browser;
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
  calendar.clock.set(NOW);
  hub.addUser("ana");
  await signIn(calendar, hub, calendar.browser(), "ana");
  hub.addUser("ben");
  ben = calendar.browser();
  await signIn(calendar, hub, ben, "ben");
  ({ page } = await openPage(chromium, calendar, { signedIn: ben, timezoneId: "UTC" }));
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-01`);
  await page.locator("[data-view]").waitFor();
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

type Event = Record<string, unknown>;

async function events(): Promise<Event[]> {
  const res = await ben.json("GET", `${calendar.config.appUrl}/api/occurrences?start=2026-06-01T00:00:00Z&end=2026-07-01T00:00:00Z&timeZone=UTC`);
  return JSON.parse(res.body).occurrences;
}

function field(): Locator {
  return page.getByRole("textbox", { name: "Quick add" });
}

function preview(): Locator {
  return page.getByRole("region", { name: "Quick add preview" });
}

test("typing shows a preview, nothing is saved until Enter, then the event is created and shown", async () => {
  await field().fill("Lunch with Ana Fri 1pm at Luigi's");

  await expect.poll(() => preview().textContent()).toContain("Luigi's");
  const text = await preview().textContent();
  expect(text).toContain("Lunch with Ana");
  expect(text).toContain("19 Jun");
  expect(text).toContain("13:00");
  expect(text).toContain("ana");
  expect(await events()).toEqual([]);

  await field().press("Enter");

  await expect.poll(events).toMatchObject([
    { title: "Lunch with Ana", location: "Luigi's", start: "2026-06-19T13:00:00.000Z", end: "2026-06-19T14:00:00.000Z" },
  ]);
  await expect.poll(() => field().inputValue()).toBe("");
  await preview().waitFor({ state: "detached" });
  // The view moved to the event's week and shows it.
  await page.locator('[data-date="2026-06-19"]').getByText("Lunch with Ana").waitFor();
  await page.getByRole("status").getByText("Event created").waitFor();
});

test("repeats and unknown guests show in the preview", async () => {
  await field().fill("Standup every weekday 9:30am with Dora");

  await expect.poll(() => preview().textContent()).toContain("Dora (not on Calendar)");
  expect(await preview().textContent()).toContain("Weekly on Monday, Tuesday, Wednesday, Thursday, Friday");
});

test("More options opens the draft in the event dialog to change before saving", async () => {
  await field().fill("Holiday Jun 24-26");
  await expect.poll(() => preview().textContent()).toContain("(all day)");

  await preview().getByRole("button", { name: "More options" }).click();

  const dialog = page.getByRole("dialog", { name: "New event" });
  await expect.poll(() => dialog.getByLabel("Title").inputValue()).toBe("Holiday");
  expect(await dialog.getByLabel("All day").isChecked()).toBe(true);
  await dialog.getByLabel("Title").fill("Beach holiday");
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect.poll(events).toMatchObject([{ title: "Beach holiday", allDay: true, start: "2026-06-24", end: "2026-06-27" }]);
});

test("guests quick add knows are invited, both on Enter and through More options", async () => {
  const guestsOf = async (title: string) => {
    const found = (await events()).find((o) => (o.title as string).startsWith(title));
    if (!found) return null;
    const res = await ben.json("GET", `${calendar.config.appUrl}/api/events/${found.eventId as string}`);
    return (JSON.parse(res.body).guests as { username: string }[]).map((g) => g.username);
  };
  await field().fill("Lunch with Ana Fri 1pm with Dora");
  await expect.poll(() => preview().textContent()).toContain("Dora (not on Calendar)");
  await field().press("Enter");
  await expect.poll(() => guestsOf("Lunch with Ana")).toEqual(["ana"]);
  // Adding clears the field once the views have reloaded; typing before then would be wiped.
  await expect.poll(() => field().inputValue()).toBe("");

  await field().fill("Review with Ana Thu 3pm");
  await expect.poll(() => preview().textContent()).toContain("ana");
  await preview().getByRole("button", { name: "More options" }).click();
  const dialog = page.getByRole("dialog", { name: "New event" });
  await expect.poll(() => dialog.getByRole("list", { name: "Guest list" }).textContent()).toContain("ana");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => guestsOf("Review with Ana")).toEqual(["ana"]);
});

test("Escape clears the field and its preview", async () => {
  await field().fill("Dentist tomorrow");
  await preview().waitFor();

  await field().press("Escape");

  expect(await field().inputValue()).toBe("");
  await preview().waitFor({ state: "detached" });
  expect(await events()).toEqual([]);
});

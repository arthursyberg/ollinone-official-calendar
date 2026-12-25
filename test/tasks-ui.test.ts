import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Tasks in the browser app: shown in the views, ticked off, created and edited.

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
  ({ page } = await openPage(chromium, calendar, { signedIn: ana, timezoneId: "Europe/Prague" }));
});

afterEach(async () => {
  await page?.context().close();
  await calendar?.stop();
  await hub?.stop();
});

type Task = { id: string; title: string; dueDate: string | null; dueTime: string | null; completed: boolean; notes: string };

async function createTask(task: Record<string, unknown>): Promise<Task> {
  const res = await ana.json("POST", `${calendar.config.appUrl}/api/tasks`, task);
  expect(res.status).toBe(201);
  return JSON.parse(res.body);
}

async function tasks(): Promise<Task[]> {
  return JSON.parse((await ana.json("GET", `${calendar.config.appUrl}/api/tasks`)).body).tasks;
}

async function open(query: string) {
  await page.goto(`${calendar.config.appUrl}/?${query}`);
  await page.locator("[data-view]").waitFor();
}

function main(): Locator {
  return page.getByRole("main");
}

/** A task's tick box in the view. */
function tick(title: string): Locator {
  return main().getByRole("checkbox", { name: title, exact: true });
}

/** How opaque the element shows, counting its ancestors (tests have no DOM types, hence the loose typing). */
function opacity(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const style = (globalThis as unknown as { getComputedStyle(node: unknown): { opacity: string } }).getComputedStyle;
    let opacity = 1;
    for (let node = el as { parentElement: unknown } | null; node; node = node.parentElement as typeof node) {
      opacity *= Number(style(node).opacity);
    }
    return opacity;
  });
}

test("tasks show on their due day in the day, week, month and agenda views", async () => {
  await createTask({ title: "Send report", dueDate: "2026-06-16" });
  await createTask({ title: "Call the bank", dueDate: "2026-06-17", dueTime: "14:30" });
  await createTask({ title: "Renew passport", dueDate: "2026-07-20" });

  await open("view=day&date=2026-06-16");
  await tick("Send report").waitFor();
  expect(await tick("Call the bank").count()).toBe(0);

  await open("view=week&date=2026-06-16");
  await tick("Call the bank").waitFor();
  const wednesday = (await main().locator('[data-date="2026-06-17"]').boundingBox())!;
  const box = (await tick("Call the bank").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(wednesday.x - 1);
  expect(box.x).toBeLessThan(wednesday.x + wednesday.width);
  expect(await main().getByRole("button", { name: /^Call the bank/ }).textContent()).toMatch(/14:30|2:30/);
  expect(await tick("Renew passport").count()).toBe(0);

  await open("view=month&date=2026-06-16");
  await main().locator('[data-date="2026-06-16"]').getByRole("checkbox", { name: "Send report" }).waitFor();
  await main().locator('[data-date="2026-06-17"]').getByRole("checkbox", { name: "Call the bank" }).waitFor();

  await open("view=agenda&date=2026-06-16");
  await tick("Send report").waitFor();
  await tick("Call the bank").waitFor();
  expect(await main().getByRole("heading", { name: /16 June/ }).count()).toBe(1);
});

test("ticking a task off completes it and fades it; unticking reopens it", async () => {
  await createTask({ title: "Send report", dueDate: "2026-06-16" });
  await open("view=week&date=2026-06-16");
  const fresh = await opacity(tick("Send report"));

  await tick("Send report").check();
  await expect.poll(async () => (await tasks())[0]!.completed).toBe(true);
  expect(await tick("Send report").isChecked()).toBe(true);
  expect(await opacity(tick("Send report"))).toBeLessThan(fresh);

  await tick("Send report").uncheck();
  await expect.poll(async () => (await tasks())[0]!.completed).toBe(false);
  expect(await opacity(tick("Send report"))).toBe(fresh);
});

test("a task is created from the sidebar with a due date and time, and shows in the view", async () => {
  await open("view=week&date=2026-06-16");

  await page.getByRole("button", { name: "Add a to-do" }).click();
  const dialog = page.getByRole("dialog", { name: "New to-do" });
  await dialog.getByLabel("Title").fill("Water the plants");
  await dialog.getByLabel("Due date").fill("2026-06-18");
  await dialog.getByLabel("Due time").fill("08:15");
  await dialog.getByLabel("Notes").fill("The balcony ones too");
  await dialog.getByRole("button", { name: "Save" }).click();

  await tick("Water the plants").waitFor();
  expect(await tasks()).toMatchObject([
    { title: "Water the plants", dueDate: "2026-06-18", dueTime: "08:15", notes: "The balcony ones too", completed: false },
  ]);
});

test("tasks without a due date are listed in the sidebar, and a task is edited and deleted from its dialog", async () => {
  await createTask({ title: "Learn Czech" });
  await open("view=week&date=2026-06-16");
  const sidebar = page.getByRole("region", { name: "To-dos" });
  await sidebar.getByRole("checkbox", { name: "Learn Czech" }).waitFor();

  await sidebar.getByRole("button", { name: /^Learn Czech/ }).click();
  let dialog = page.getByRole("dialog", { name: "Edit to-do" });
  await dialog.getByLabel("Due date").fill("2026-06-19");
  await dialog.getByRole("button", { name: "Save" }).click();
  await tick("Learn Czech").waitFor();
  await expect.poll(() => sidebar.getByRole("checkbox", { name: "Learn Czech" }).count()).toBe(0);
  expect(await tasks()).toMatchObject([{ title: "Learn Czech", dueDate: "2026-06-19", dueTime: null }]);

  await main().getByRole("button", { name: /^Learn Czech/ }).click();
  dialog = page.getByRole("dialog", { name: "Edit to-do" });
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect.poll(() => tick("Learn Czech").count()).toBe(0);
  expect(await tasks()).toEqual([]);
});

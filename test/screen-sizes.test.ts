import type { Browser as Chromium, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { ok } from "./harness/people.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

/**
 * Screen sizes from a small phone to a 4K display (#44, extended by #45 and #46).
 */
export const SCREEN_SIZES = [
  { name: "phone portrait", width: 320, height: 568, hasTouch: true },
  { name: "phone landscape", width: 568, height: 320, hasTouch: true },
  { name: "tablet portrait", width: 768, height: 1024, hasTouch: true },
  { name: "laptop", width: 1280, height: 800, hasTouch: false },
  { name: "desktop", width: 1920, height: 1080, hasTouch: false },
  { name: "4k", width: 3840, height: 2160, hasTouch: false },
] as const;

const VIEWS = ["day", "week", "month", "year", "agenda", "custom"] as const;
const ZONE = "Europe/Prague";

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let ana: Browser;
let page: Page | undefined;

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
});

afterEach(async () => {
  await page?.context().close();
  page = undefined;
  await calendar?.stop();
  await hub?.stop();
});

async function seedBusyCalendar() {
  await ok(ana, "POST", "/calendars", { name: "Very Long Household Shared Calendar Name" });
  for (let i = 1; i <= 6; i++) {
    const startHour = String(i + 7).padStart(2, "0");
    const endHour = String(i + 8).padStart(2, "0");
    await ok(ana, "POST", "/events", {
      title: `Long Event Title Number ${i} With Extra Words`,
      start: `2026-06-16T${startHour}:00:00+02:00`,
      end: `2026-06-16T${endHour}:00:00+02:00`,
      timeZone: ZONE,
      location: "Conference Room Down The Hall",
    });
  }
  await ok(ana, "POST", "/tasks", { title: "A very long to-do item title for narrow screens", dueDate: "2026-06-16" });
}

async function openAtSize(
  size: { name: string; width: number; height: number; hasTouch: boolean },
  query = "view=week&date=2026-06-16",
): Promise<Page> {
  const opened = await openPage(chromium, calendar, {
    signedIn: ana,
    timezoneId: ZONE,
    context: {
      viewport: { width: size.width, height: size.height },
      hasTouch: size.hasTouch,
      reducedMotion: "reduce",
    },
  });
  page = opened.page;
  await page.goto(`${calendar.config.appUrl}/?${query}`);
  await page.locator("[data-view]").waitFor();
  return page;
}

async function expectNoHorizontalPageScroll(p: Page, label: string) {
  const dims = await p.evaluate<{ scrollWidth: number; clientWidth: number }>(
    "({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth })",
  );
  expect(dims.scrollWidth, `${label}: page scrolled sideways`).toBeLessThanOrEqual(dims.clientWidth);
}

interface ControlBox {
  label: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

async function visibleControlBoxes(p: Page, containerSelector: string): Promise<ControlBox[]> {
  return p.evaluate<ControlBox[]>(
    `(() => {
      const root = document.querySelector(${JSON.stringify(containerSelector)});
      if (!root) return [];
      const out = [];
      for (const el of root.querySelectorAll("button, input, select, a")) {
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        out.push({
          label: el.getAttribute("aria-label") || (el.textContent || "").trim() || el.tagName,
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
        });
      }
      return out;
    })()`,
  );
}

for (const size of SCREEN_SIZES) {
  test(`every view fits ${size.name} (${size.width}×${size.height}) without sideways page scroll`, async () => {
    await seedBusyCalendar();
    const p = await openAtSize(size);
    for (const view of VIEWS) {
      await p.goto(`${calendar.config.appUrl}/?view=${view}&date=2026-06-16`);
      await p.locator("[data-view]").waitFor();
      await expectNoHorizontalPageScroll(p, `${size.name} ${view}`);
    }
  });

  test(`top bar and open sidebar controls stay inside ${size.name} (${size.width}×${size.height})`, async () => {
    await seedBusyCalendar();
    const p = await openAtSize(size);

    for (const box of await visibleControlBoxes(p, "header.top")) {
      expect(box.left, `${size.name} top "${box.label}" left`).toBeGreaterThanOrEqual(-0.5);
      expect(box.right, `${size.name} top "${box.label}" right`).toBeLessThanOrEqual(size.width + 0.5);
      expect(box.top, `${size.name} top "${box.label}" top`).toBeGreaterThanOrEqual(-0.5);
      expect(box.bottom, `${size.name} top "${box.label}" bottom`).toBeLessThanOrEqual(size.height + 0.5);
    }

    if (size.width >= 1280) {
      expect(await p.getByRole("button", { name: "Menu", exact: true }).isVisible()).toBe(false);
      expect(await p.locator("aside#sidebar").isVisible()).toBe(true);
      const sidebarWidth = await p.evaluate<number>("document.querySelector('aside#sidebar').getBoundingClientRect().width");
      expect(sidebarWidth).toBe(280);
      expect(await p.getByRole("group", { name: "View" }).isVisible()).toBe(true);
    } else {
      const menu = p.getByRole("button", { name: "Menu", exact: true });
      expect(await menu.isVisible()).toBe(true);
      expect(await menu.getAttribute("aria-expanded")).toBe("false");
      expect(await menu.getAttribute("aria-controls")).toBe("sidebar");
      expect(await p.locator("aside#sidebar").isVisible()).toBe(false);
      await menu.click();
      await expect.poll(() => p.locator("aside#sidebar").isVisible()).toBe(true);
      expect(await menu.getAttribute("aria-expanded")).toBe("true");
    }

    for (const box of await visibleControlBoxes(p, "aside#sidebar")) {
      expect(box.left, `${size.name} sidebar "${box.label}" left`).toBeGreaterThanOrEqual(-0.5);
      expect(box.right, `${size.name} sidebar "${box.label}" right`).toBeLessThanOrEqual(size.width + 0.5);
    }
  });
}

test("sidebar drawer opens and closes with touch alone and keyboard alone, restoring focus", async () => {
  const size = SCREEN_SIZES[0]; // 320×568 with touch
  const p = await openAtSize(size);
  const menu = p.getByRole("button", { name: "Menu", exact: true });
  const sidebar = p.locator("aside#sidebar");

  // Touch alone: tap menu -> open, tap backdrop -> close, tap menu -> open, tap close button -> close.
  expect(await menu.getAttribute("aria-expanded")).toBe("false");
  await menu.tap();
  await expect.poll(() => sidebar.isVisible()).toBe(true);
  expect(await menu.getAttribute("aria-expanded")).toBe("true");
  await p.touchscreen.tap(size.width - 10, size.height / 2);
  await expect.poll(() => sidebar.isVisible()).toBe(false);
  expect(await menu.getAttribute("aria-expanded")).toBe("false");

  await menu.tap();
  await expect.poll(() => sidebar.isVisible()).toBe(true);
  await p.getByRole("button", { name: "Close menu" }).tap();
  await expect.poll(() => sidebar.isVisible()).toBe(false);
  expect(await menu.getAttribute("aria-expanded")).toBe("false");

  // Keyboard alone: Enter opens and moves focus into sidebar; Escape closes and returns focus to menu.
  await menu.focus();
  await p.keyboard.press("Enter");
  await expect.poll(() => sidebar.isVisible()).toBe(true);
  expect(await menu.getAttribute("aria-expanded")).toBe("true");
  expect(await p.evaluate<boolean>("Boolean(document.activeElement?.closest('#sidebar'))")).toBe(true);

  await p.keyboard.press("Escape");
  await expect.poll(() => sidebar.isVisible()).toBe(false);
  expect(await menu.getAttribute("aria-expanded")).toBe("false");
  expect(await p.evaluate<boolean>("document.activeElement === document.querySelector('.menu-button')")).toBe(true);
});

test("landscape phone (568×320) leaves at least two thirds of the height to the calendar", async () => {
  const landscape = SCREEN_SIZES[1]; // 568×320
  const p = await openAtSize(landscape);
  const sheetHeight = await p.evaluate<number>("document.querySelector('.sheet').getBoundingClientRect().height");
  expect(sheetHeight).toBeGreaterThanOrEqual((landscape.height * 2) / 3);
});

test("server-written error pages and offline notice fit on a phone", async () => {
  const phone = SCREEN_SIZES[0]; // 320×568
  const p = await openAtSize(phone);

  // Offline notice
  const apiPattern = `${new URL(calendar.config.appUrl).origin}/api/**`;
  await p.context().route(apiPattern, (route) => route.abort("internetdisconnected"));
  await p.getByRole("button", { name: "Next week" }).click();
  const offlineNotice = p.locator(".offline");
  await offlineNotice.waitFor();
  await expectNoHorizontalPageScroll(p, "offline notice 320×568");
  const statusBox = await offlineNotice.boundingBox();
  expect(statusBox).not.toBeNull();
  expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(phone.width + 0.5);
  await p.context().unroute(apiPattern);

  // Server-written page (sign-in failed)
  const fresh = await openPage(chromium, calendar, {
    signedIn: "nobody",
    timezoneId: ZONE,
    context: { viewport: { width: phone.width, height: phone.height }, hasTouch: true },
  });
  await fresh.page.goto(`${calendar.config.appUrl}/auth/callback`);
  await fresh.page.locator("main").waitFor();
  await expectNoHorizontalPageScroll(fresh.page, "server error page 320×568");
  const mainBox = await fresh.page.locator("main").boundingBox();
  expect(mainBox).not.toBeNull();
  expect(mainBox!.x + mainBox!.width).toBeLessThanOrEqual(phone.width + 0.5);
  await fresh.context.close();
});

async function seedDialogsData() {
  const review = await ok(ana, "POST", "/events", {
    title: "Review",
    start: "2026-06-16T10:00:00+02:00",
    end: "2026-06-16T11:00:00+02:00",
    timeZone: ZONE,
    location: "Room 1",
  });
  await ok(ana, "POST", "/events", {
    title: "Standup",
    start: "2026-06-15T09:00:00+02:00",
    end: "2026-06-15T09:15:00+02:00",
    timeZone: ZONE,
    rrule: "FREQ=WEEKLY;COUNT=5",
  });
  await ok(ana, "POST", "/tasks", { title: "Call bank" });
  await ok(ana, "POST", "/calendars", { name: "Work" });

  hub.addUser("ben");
  const ben = calendar.browser();
  await signIn(calendar, hub, ben, "ben");
  await ok(ben, "PATCH", "/me", { timeZone: ZONE });
  await ok(ana, "POST", `/events/${review.id}/guests`, { username: "ben" });
  await ok(ben, "PUT", `/events/${review.id}/proposal`, {
    start: "2026-06-16T16:00:00+02:00",
    end: "2026-06-16T17:00:00+02:00",
  });
  await ok(ben, "POST", "/events", {
    title: "Planning",
    start: "2026-06-16T14:00:00+02:00",
    end: "2026-06-16T15:00:00+02:00",
    timeZone: ZONE,
    guests: ["ana"],
  });
}

async function expectInsideWindow(p: Page, locator: ReturnType<Page["locator"]>, size: (typeof SCREEN_SIZES)[number], label: string) {
  await expect
    .poll(
      async () => {
        const box = await locator.boundingBox();
        if (!box) return false;
        return (
          box.x >= -0.5 &&
          box.y >= -0.5 &&
          box.x + box.width <= size.width + 0.5 &&
          box.y + box.height <= size.height + 0.5
        );
      },
      { timeout: 1000 },
    )
    .toBe(true);
  const internalOverflow = await locator.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(internalOverflow, `${label}: overflows horizontally inside itself`).toBe(false);
  await expectNoHorizontalPageScroll(p, label);
}

async function openSidebarIfClosed(p: Page) {
  const sidebar = p.locator("aside#sidebar");
  if (!(await sidebar.isVisible())) {
    await p.getByRole("button", { name: "Menu", exact: true }).click();
    await expect.poll(() => sidebar.isVisible()).toBe(true);
  }
}

async function closeSidebarIfMobile(p: Page) {
  const closeBtn = p.getByRole("button", { name: "Close menu" });
  if (await closeBtn.isVisible()) {
    await closeBtn.click();
    await expect.poll(() => p.locator("aside#sidebar").isVisible()).toBe(false);
  }
}

for (const size of SCREEN_SIZES) {
  test(`every dialog, search, quick add and undo bar fits ${size.name} (${size.width}×${size.height})`, async () => {
    await seedDialogsData();
    const p = await openAtSize(size);
    const main = p.getByRole("main");
    const event = (title: string) => main.getByRole("button", { name: new RegExp(`^${title},`) }).first();
    await event("Review").waitFor();

    // 1. EventDialog with all options (More options + Repeat + Guests)
    await p.keyboard.press("c");
    const newEvent = p.getByRole("dialog", { name: "New event" });
    await newEvent.waitFor();
    await newEvent.getByText("More options").click();
    await newEvent.getByLabel("Repeat").selectOption("WEEKLY");
    await expectInsideWindow(p, newEvent, size, `${size.name} EventDialog`);
    if (size.width >= 1280) {
      await expect.poll(async () => (await newEvent.boundingBox())!.width).toBeCloseTo(600, 0);
    }
    const saveBtn = newEvent.getByRole("button", { name: "Save" });
    await saveBtn.scrollIntoViewIfNeeded();
    expect(await saveBtn.isVisible()).toBe(true);
    await p.keyboard.press("Escape");
    await newEvent.waitFor({ state: "detached" });

    // 2. FindTimeDialog
    await event("Review").click();
    const editReview = p.getByRole("dialog", { name: "Edit event" });
    await editReview.waitFor();
    await editReview.getByRole("button", { name: "Find a time" }).click();
    const findTime = p.getByRole("dialog", { name: "Find a time" });
    await findTime.getByRole("list", { name: "Suggested times" }).waitFor();
    await expectInsideWindow(p, findTime, size, `${size.name} FindTimeDialog`);
    await p.keyboard.press("Escape");
    await findTime.waitFor({ state: "detached" });
    await p.keyboard.press("Escape");
    await editReview.waitFor({ state: "detached" });

    // 3. ScopeDialog
    await event("Standup").click();
    const editStandup = p.getByRole("dialog", { name: "Edit event" });
    await editStandup.waitFor();
    await editStandup.getByRole("button", { name: "Delete" }).click();
    const scope = p.getByRole("dialog", { name: "Delete repeating event" });
    await scope.waitFor();
    await expectInsideWindow(p, scope, size, `${size.name} ScopeDialog`);
    if (size.width >= 1280) {
      await expect.poll(async () => (await scope.boundingBox())!.width).toBeCloseTo(400, 0);
    }
    await scope.getByRole("button", { name: "Cancel" }).click();
    await scope.waitFor({ state: "detached" });
    await p.keyboard.press("Escape");
    await editStandup.waitFor({ state: "detached" });

    // 4. EventDetails (invitation + propose a new time)
    await event("Planning").click();
    const details = p.getByRole("dialog", { name: "Planning" });
    await details.waitFor();
    await details.getByRole("button", { name: "Propose a new time" }).click();
    await details.getByRole("form", { name: "Propose a new time" }).waitFor();
    await expectInsideWindow(p, details, size, `${size.name} EventDetails`);
    if (size.width >= 1280) {
      await expect.poll(async () => (await details.boundingBox())!.width).toBeCloseTo(520, 0);
    }
    await p.keyboard.press("Escape");
    await details.waitFor({ state: "detached" });

    // 5. SettingsDialog
    await p.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = p.getByRole("dialog", { name: "Settings" });
    await settings.waitFor();
    await expectInsideWindow(p, settings, size, `${size.name} SettingsDialog`);
    if (size.width >= 1280) {
      await expect.poll(async () => (await settings.boundingBox())!.width).toBeCloseTo(560, 0);
    }
    await p.keyboard.press("Escape");
    await settings.waitFor({ state: "detached" });

    // 6. CalendarDialog + Sharing + Delete alertdialog (in sidebar)
    await openSidebarIfClosed(p);
    await p.getByRole("button", { name: "Settings for Work" }).click();
    const calDialog = p.getByRole("dialog", { name: "Calendar settings" });
    await calDialog.waitFor();
    await expectInsideWindow(p, calDialog, size, `${size.name} CalendarDialog`);
    if (size.width >= 1280) {
      await expect.poll(async () => (await calDialog.boundingBox())!.width).toBeCloseTo(480, 0);
    }
    await calDialog.getByRole("button", { name: "Delete" }).click();
    const confirm = p.getByRole("alertdialog");
    await confirm.waitFor();
    await expectInsideWindow(p, confirm, size, `${size.name} alertdialog`);
    await p.keyboard.press("Escape");
    await confirm.waitFor({ state: "detached" });
    await p.keyboard.press("Escape");
    await calDialog.waitFor({ state: "detached" });

    // 7. TaskDialog (in sidebar)
    await openSidebarIfClosed(p);
    await p.getByRole("complementary").getByRole("button", { name: /^Call bank/ }).click();
    const taskDialog = p.getByRole("dialog", { name: "Edit to-do" });
    await taskDialog.waitFor();
    await expectInsideWindow(p, taskDialog, size, `${size.name} TaskDialog`);
    await p.keyboard.press("Escape");
    await taskDialog.waitFor({ state: "detached" });

    // 8. ShortcutsDialog (in sidebar)
    await openSidebarIfClosed(p);
    await p.getByRole("button", { name: "Keyboard shortcuts" }).click();
    const shortcuts = p.getByRole("dialog", { name: "Keyboard shortcuts" });
    await shortcuts.waitFor();
    await expectInsideWindow(p, shortcuts, size, `${size.name} ShortcutsDialog`);
    if (size.width >= 1280) {
      await expect.poll(async () => (await shortcuts.boundingBox())!.width).toBeCloseTo(460, 0);
    }
    await p.keyboard.press("Escape");
    await shortcuts.waitFor({ state: "detached" });

    // 9. QuickAdd preview (in sidebar)
    await openSidebarIfClosed(p);
    const quick = p.getByRole("textbox", { name: "Quick add" });
    await quick.fill("Lunch Fri 1pm weekly");
    const preview = p.getByRole("region", { name: "Quick add preview" });
    await preview.getByText("Lunch").waitFor();
    const addBtn = preview.getByRole("button", { name: "Add" });
    await addBtn.scrollIntoViewIfNeeded();
    await expectInsideWindow(p, addBtn, size, `${size.name} QuickAdd Add button`);
    const previewOverflow = await preview.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(previewOverflow, `${size.name} QuickAdd preview overflows horizontally`).toBe(false);
    await expectNoHorizontalPageScroll(p, `${size.name} QuickAdd preview`);
    await quick.press("Escape");
    await preview.waitFor({ state: "detached" });
    await closeSidebarIfMobile(p);

    // 10. SearchBox + results
    const searchToggle = p.getByRole("button", { name: "Search events" });
    if (await searchToggle.isVisible()) {
      await searchToggle.click();
    }
    const search = p.getByRole("searchbox");
    await search.fill("Review");
    await search.press("Enter");
    const results = p.getByRole("region", { name: "Search results" });
    await results.getByRole("button", { name: /^Review,/ }).waitFor();
    await expectInsideWindow(p, results, size, `${size.name} SearchBox results`);
    await search.press("Escape");
    await results.waitFor({ state: "detached" });
    if (await search.isVisible()) await search.press("Escape");

    // 11. StatusBar (undo bar)
    await event("Review").focus();
    await p.keyboard.press("ArrowDown");
    const status = p.getByRole("status").filter({ has: p.getByRole("button", { name: "Undo" }) });
    await status.waitFor();
    await expectInsideWindow(p, status, size, `${size.name} StatusBar`);
  });
}

test("fields and labels do not overlap at 320px with long names, and Find a time works with several guests", async () => {
  const longCal = "Very Long Household Shared Calendar Name That Keeps Going";
  const cal = await ok(ana, "POST", "/calendars", { name: longCal });
  const longUsers = ["alexandra_long_household_name", "bartholomew_long_household_name", "christopher_long_household_name"];
  for (const username of longUsers) {
    hub.addUser(username);
    const b = calendar.browser();
    await signIn(calendar, hub, b, username);
    await ok(b, "PATCH", "/me", { timeZone: ZONE });
  }
  await ok(ana, "POST", `/calendars/${cal.id}/shares`, { username: longUsers[0], role: "editor" });
  await ok(ana, "POST", "/events", {
    calendarId: cal.id,
    title: "Long Household Planning Meeting",
    start: "2026-06-16T10:00:00+02:00",
    end: "2026-06-16T11:00:00+02:00",
    timeZone: ZONE,
    guests: longUsers,
  });

  const phone = SCREEN_SIZES[0]; // 320×568
  const p = await openAtSize(phone);
  await p.getByRole("main").getByRole("button", { name: /^Long Household Planning Meeting,/ }).first().click();

  const edit = p.getByRole("dialog", { name: "Edit event" });
  await edit.waitFor();
  await edit.getByText("More options").click();
  await edit.getByLabel("Repeat").selectOption("WEEKLY");

  // Check controls stay inside dialog horizontally and sibling controls do not overlap.
  const dialogBox = (await edit.boundingBox())!;
  const controls = await p.evaluate<ControlBox[]>(`(() => {
    const out = [];
    for (const el of document.querySelector(".event-dialog").querySelectorAll("button, input, select, textarea")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      out.push({
        label: el.getAttribute("aria-label") || (el.textContent || "").trim() || el.tagName,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
      });
    }
    return out;
  })()`);
  for (const c of controls) {
    expect(c.left, `control "${c.label}" left`).toBeGreaterThanOrEqual(dialogBox.x - 0.5);
    expect(c.right, `control "${c.label}" right`).toBeLessThanOrEqual(dialogBox.x + dialogBox.width + 0.5);
  }
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i]!;
      const b = controls[j]!;
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      expect(overlapX > 2 && overlapY > 2, `controls "${a.label}" and "${b.label}" overlap`).toBe(false);
    }
  }

  // Find a time with 4 people (ana + 3 long-named guests) at 320px.
  await edit.getByRole("button", { name: "Find a time" }).click();
  const findTime = p.getByRole("dialog", { name: "Find a time" });
  const suggestions = findTime.getByRole("list", { name: "Suggested times" });
  await suggestions.waitFor();
  await expectInsideWindow(p, findTime, phone, "FindTimeDialog 320px 4 people");

  const headWidths = await p.evaluate<number[]>(
    `Array.from(document.querySelectorAll(".find-time-head")).map((el) => el.getBoundingClientRect().width)`,
  );
  expect(headWidths.length).toBe(4);
  for (const w of headWidths) expect(w).toBeGreaterThanOrEqual(80);

  // Pick the first suggested time slot and confirm FindTimeDialog closes back to Edit event.
  await suggestions.getByRole("button").first().click();
  await findTime.waitFor({ state: "detached" });
  await p.keyboard.press("Escape");
  await edit.waitFor({ state: "detached" });

  // Calendar settings with long calendar name and long-named share at 320px.
  await openSidebarIfClosed(p);
  await p.getByRole("button", { name: `Settings for ${longCal}` }).click();
  const calDialog = p.getByRole("dialog", { name: "Calendar settings" });
  await calDialog.waitFor();
  await expectInsideWindow(p, calDialog, phone, "CalendarDialog long names 320px");
});

test("short window (simulating on-screen keyboard) keeps focused field and Save reachable", async () => {
  const short = { name: "short keyboard", width: 320, height: 260, hasTouch: true } as const;
  const p = await openAtSize(short);
  await p.keyboard.press("c");
  const dialog = p.getByRole("dialog", { name: "New event" });
  await dialog.waitFor();
  await dialog.getByText("More options").click();

  const title = dialog.getByLabel("Title");
  await title.fill("Keyboard test event");

  const description = dialog.getByLabel("Description");
  await description.scrollIntoViewIfNeeded();
  await description.focus();
  await description.fill("Important note");
  const descBox = await description.boundingBox();
  expect(descBox).not.toBeNull();
  expect(descBox!.y).toBeGreaterThanOrEqual(-0.5);
  expect(descBox!.y + descBox!.height).toBeLessThanOrEqual(short.height + 0.5);

  const save = dialog.getByRole("button", { name: "Save" });
  await save.scrollIntoViewIfNeeded();
  const saveBox = await save.boundingBox();
  expect(saveBox).not.toBeNull();
  expect(saveBox!.y).toBeGreaterThanOrEqual(-0.5);
  expect(saveBox!.y + saveBox!.height).toBeLessThanOrEqual(short.height + 0.5);
  await save.click();
  await dialog.waitFor({ state: "detached" });
});

test("turning or resizing the window keeps what was typed", async () => {
  const p = await openAtSize(SCREEN_SIZES[0]); // 320×568

  // EventDialog keeps typed values across portrait -> landscape -> desktop -> portrait.
  await p.keyboard.press("c");
  const dialog = p.getByRole("dialog", { name: "New event" });
  await dialog.waitFor();
  await dialog.getByLabel("Title").fill("Typed before turn");
  await dialog.getByLabel("Location").fill("Room 42");

  for (const next of [
    { width: 568, height: 320 },
    { width: 1280, height: 800 },
    { width: 320, height: 568 },
  ]) {
    await p.setViewportSize(next);
    expect(await dialog.getByLabel("Title").inputValue()).toBe("Typed before turn");
    expect(await dialog.getByLabel("Location").inputValue()).toBe("Room 42");
  }
  await p.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // SearchBox keeps typed query across resize.
  await p.getByRole("button", { name: "Search events" }).click();
  const search = p.getByRole("searchbox");
  await search.fill("Dentist");
  await p.setViewportSize({ width: 568, height: 320 });
  expect(await search.inputValue()).toBe("Dentist");
  await p.setViewportSize({ width: 1280, height: 800 });
  expect(await search.inputValue()).toBe("Dentist");
  await search.press("Escape");

  // QuickAdd keeps typed text across resize.
  await p.setViewportSize({ width: 320, height: 568 });
  await openSidebarIfClosed(p);
  const quick = p.getByRole("textbox", { name: "Quick add" });
  await quick.fill("Coffee tomorrow 9am");
  await p.setViewportSize({ width: 568, height: 320 });
  expect(await quick.inputValue()).toBe("Coffee tomorrow 9am");
  await p.setViewportSize({ width: 1280, height: 800 });
  expect(await quick.inputValue()).toBe("Coffee tomorrow 9am");
});

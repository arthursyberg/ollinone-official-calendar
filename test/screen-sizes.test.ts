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
  await ok(ana, "PATCH", "/settings", { secondTimeZone: "America/New_York" });
  await ok(ana, "POST", "/calendars", { name: "Very Long Household Shared Calendar Name" });
  await ok(ana, "POST", "/events", {
    title: "Multi-Day Household Trip With Very Long Event Title",
    start: "2026-06-15",
    end: "2026-06-18",
    allDay: true,
    timeZone: ZONE,
  });
  await ok(ana, "POST", "/events", {
    title: "Overlapping Event Alpha With Long Title",
    start: "2026-06-16T09:00:00+02:00",
    end: "2026-06-16T10:30:00+02:00",
    timeZone: ZONE,
    location: "Conference Room Down The Hall",
  });
  await ok(ana, "POST", "/events", {
    title: "Overlapping Event Beta With Long Title",
    start: "2026-06-16T09:30:00+02:00",
    end: "2026-06-16T11:00:00+02:00",
    timeZone: ZONE,
    location: "Room B",
  });
  for (let i = 1; i <= 4; i++) {
    const startHour = String(i + 11).padStart(2, "0");
    const endHour = String(i + 12).padStart(2, "0");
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

    if (size.hasTouch) {
      for (const selector of [".side-head button.icon", ".mini-head button.icon", ".mini-month .day-button", ".calendar-actions button.icon"]) {
        const box = await p.locator(`aside#sidebar ${selector}`).first().boundingBox();
        expect(box, `${size.name} ${selector} box`).not.toBeNull();
        expect(box!.width, `${size.name} ${selector} width`).toBeGreaterThanOrEqual(32);
        expect(box!.height, `${size.name} ${selector} height`).toBeGreaterThanOrEqual(32);
      }
    } else if (size.width >= 1280) {
      const actionBox = await p.locator("aside#sidebar .calendar-actions button.icon").first().boundingBox();
      expect(actionBox).not.toBeNull();
      expect(actionBox!.width).toBe(24);
      expect(actionBox!.height).toBe(24);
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

test("an address that names a view opens that view at every size; narrow screens default to day", async () => {
  for (const size of [SCREEN_SIZES[0], SCREEN_SIZES[3]]) {
    const p = await openAtSize(size, "date=2026-06-16");
    const defaultCols = await p.locator("[data-view] [data-date]").count();
    expect(defaultCols, `${size.name} default view`).toBe(size.width < 768 ? 1 : 7);

    for (const view of VIEWS) {
      await p.goto(`${calendar.config.appUrl}/?view=${view}&date=2026-06-16`);
      await p.locator("[data-view]").waitFor();
      if (view === "day") expect(await p.locator(".week [data-date]").count()).toBe(1);
      else if (view === "week") expect(await p.locator(".week [data-date]").count()).toBe(7);
      else if (view === "custom") expect(await p.locator(".week [data-date]").count()).toBe(4);
      else expect(await p.locator(`.${view}[data-view]`).count()).toBe(1);
    }
    await p.context().close();
    page = undefined;
  }
});

test("week and custom views scroll inside their frame with sticky headers and hour gutters", async () => {
  await seedBusyCalendar();
  for (const size of SCREEN_SIZES) {
    const p = await openAtSize(size, "view=week&date=2026-06-16");
    if (size.width < 1024) {
      for (const view of ["week", "custom"] as const) {
        await p.goto(`${calendar.config.appUrl}/?view=${view}&date=2026-06-16`);
        await p.locator('.day[data-date="2026-06-16"] [data-event]').first().waitFor();
        await expectNoHorizontalPageScroll(p, `${size.name} ${view}`);

        const metrics = await p.evaluate<{
          scrollWidth: number;
          clientWidth: number;
          dayWidth: number;
          overlapWidths: number[];
        }>(`(() => {
          const week = document.querySelector(".week");
          const day = document.querySelector('.day[data-date="2026-06-16"]');
          const overlaps = [...day.querySelectorAll('[data-event]')].filter(el => el.textContent?.includes("Overlapping Event"));
          return {
            scrollWidth: week.scrollWidth,
            clientWidth: week.clientWidth,
            dayWidth: day.getBoundingClientRect().width,
            overlapWidths: overlaps.map(el => el.getBoundingClientRect().width),
          };
        })()`);

        expect(metrics.scrollWidth, `${size.name} ${view} scrolls inside frame`).toBeGreaterThan(metrics.clientWidth);
        expect(metrics.dayWidth, `${size.name} ${view} day width`).toBeGreaterThanOrEqual(110);
        expect(metrics.overlapWidths.length).toBe(2);
        for (const w of metrics.overlapWidths) {
          expect(w, `${size.name} ${view} overlapping event width`).toBeGreaterThanOrEqual(45);
        }

        // Scroll horizontally and vertically inside .week and verify sticky headers & both time zone gutters stay visible.
        const sticky = await p.evaluate<{
          weekTop: number;
          weekLeft: number;
          headTop: number;
          gutterLefts: number[];
        }>(`(() => {
          const week = document.querySelector(".week");
          week.scrollLeft = 180;
          week.scrollTop = 200;
          const wr = week.getBoundingClientRect();
          const hr = document.querySelector(".week-head").getBoundingClientRect();
          const gutters = [...document.querySelectorAll(".week-grid .gutter")].map(g => g.getBoundingClientRect().left);
          return { weekTop: wr.top, weekLeft: wr.left, headTop: hr.top, gutterLefts: gutters };
        })()`);

        expect(sticky.headTop, `${size.name} ${view} sticky head`).toBeGreaterThanOrEqual(sticky.weekTop - 1);
        expect(sticky.headTop, `${size.name} ${view} sticky head`).toBeLessThanOrEqual(sticky.weekTop + 2);
        expect(sticky.gutterLefts.length).toBe(2);
        for (const left of sticky.gutterLefts) {
          expect(left, `${size.name} ${view} sticky gutter`).toBeGreaterThanOrEqual(sticky.weekLeft - 1);
        }

        // Scroll a focused event behind the sticky header and verify the sticky header stays on top.
        const focusedEvent = p.locator('.day[data-date="2026-06-16"] [data-event]').first();
        await focusedEvent.focus();
        const stickyCheck = await p.evaluate<{ stickyZ: number; eventZ: number; overlapsSticky: boolean; hitSticky: boolean }>(`(() => {
          const week = document.querySelector(".week");
          const ev = document.querySelector('.day[data-date="2026-06-16"] [data-event]');
          const sticky = document.querySelector(".week-sticky");
          week.scrollLeft = 0;
          week.scrollTop = ev.offsetTop;
          const sr = sticky.getBoundingClientRect();
          const er = ev.getBoundingClientRect();
          const overlapsSticky = er.top < sr.bottom;
          const el = overlapsSticky ? document.elementFromPoint(er.left + er.width / 2, sr.bottom - 4) : null;
          return {
            stickyZ: Number(getComputedStyle(sticky).zIndex),
            eventZ: Number(getComputedStyle(ev).zIndex),
            overlapsSticky,
            hitSticky: Boolean(el?.closest(".week-sticky")),
          };
        })()`);
        expect(stickyCheck.stickyZ, `${size.name} ${view} sticky z-index`).toBeGreaterThan(stickyCheck.eventZ);
        if (stickyCheck.overlapsSticky) {
          expect(stickyCheck.hitSticky, `${size.name} ${view} sticky header above focused event`).toBe(true);
        }

        if (size.hasTouch) {
          const taskBox = await p.locator('.day-tasks .task input[type="checkbox"]').first().boundingBox();
          expect(taskBox, `${size.name} ${view} day-task checkbox box`).not.toBeNull();
          expect(taskBox!.width, `${size.name} ${view} day-task checkbox width`).toBeGreaterThanOrEqual(18);
          expect(taskBox!.height, `${size.name} ${view} day-task checkbox height`).toBeGreaterThanOrEqual(18);
        }
      }
    } else {
      const dims = await p.evaluate<{ scrollWidth: number; clientWidth: number }>(
        "({ scrollWidth: document.querySelector('.week').scrollWidth, clientWidth: document.querySelector('.week').clientWidth })",
      );
      expect(dims.scrollWidth, `${size.name} week fits without horizontal scroll`).toBeLessThanOrEqual(dims.clientWidth);
    }
    await p.context().close();
    page = undefined;
  }
});

test("month view shows day activity at every size and opens a day in one tap", async () => {
  await seedBusyCalendar();
  for (const size of SCREEN_SIZES) {
    const p = await openAtSize(size, "view=month&date=2026-06-16");
    const cell = p.locator('.month-cell[data-date="2026-06-16"]');
    await cell.locator(".chip").first().waitFor();
    await expectNoHorizontalPageScroll(p, `${size.name} month`);

    // At least one event chip is visible inside the cell (not clipped to 0 height on 568×320).
    const chipBox = await cell.locator(".chip").first().boundingBox();
    const cellBox = await cell.boundingBox();
    expect(chipBox).not.toBeNull();
    expect(cellBox).not.toBeNull();
    expect(chipBox!.height, `${size.name} month chip height`).toBeGreaterThanOrEqual(16);
    expect(chipBox!.y + chipBox!.height, `${size.name} month chip inside cell`).toBeLessThanOrEqual(cellBox!.y + cellBox!.height + 1);

    const dateBtn = cell.locator(".month-date");
    const dateBox = await dateBtn.boundingBox();
    expect(dateBox).not.toBeNull();
    if (size.width < 1024 || size.hasTouch) {
      expect(dateBox!.height, `${size.name} month-date tap height`).toBeGreaterThanOrEqual(32);
      expect(dateBox!.width, `${size.name} month-date tap width`).toBeGreaterThanOrEqual(32);
      if (size.height >= 768) {
        const moreBox = await cell.locator(".more").boundingBox();
        expect(moreBox).not.toBeNull();
        expect(moreBox!.height, `${size.name} month .more tap height`).toBeGreaterThanOrEqual(28);
      }
    }

    // One tap/click on the date opens Day view showing the day's events and tasks.
    if (size.hasTouch) await dateBtn.tap();
    else await dateBtn.click();
    await p.locator('.day[data-date="2026-06-16"]').waitFor();
    expect(await p.locator(".week [data-date]").count()).toBe(1);
    await p.getByText("Overlapping Event Alpha With Long Title").first().waitFor();

    await p.context().close();
    page = undefined;
  }
});

test("year view lays out months cleanly at every size and opens a busy day in one tap", async () => {
  await seedBusyCalendar();
  for (const size of SCREEN_SIZES) {
    const p = await openAtSize(size, "view=year&date=2026-06-16");
    const dayBtn = p.locator('.year [data-date="2026-06-16"]');
    await dayBtn.waitFor();
    await expectNoHorizontalPageScroll(p, `${size.name} year`);

    const layout = await p.evaluate<{
      monthsFit: boolean;
      firstRowCount: number;
      overlaps: boolean;
    }>(`(() => {
      const boxes = [...document.querySelectorAll(".year-month")].map(el => el.getBoundingClientRect());
      const monthsFit = boxes.every(b => b.left >= -0.5 && b.right <= window.innerWidth + 0.5);
      const firstTop = boxes[0]?.top ?? 0;
      const firstRow = boxes.filter(b => Math.abs(b.top - firstTop) < 5);
      let overlaps = false;
      for (let i = 1; i < firstRow.length; i++) {
        if (firstRow[i].left < firstRow[i - 1].right - 0.5) overlaps = true;
      }
      return { monthsFit, firstRowCount: firstRow.length, overlaps };
    })()`);

    expect(layout.monthsFit, `${size.name} year months fit`).toBe(true);
    expect(layout.overlaps, `${size.name} year months do not overlap`).toBe(false);
    if (size.width >= 1280) expect(layout.firstRowCount).toBe(4);

    const btnBox = await dayBtn.boundingBox();
    expect(btnBox).not.toBeNull();
    if (size.width < 1024 || size.hasTouch) {
      expect(btnBox!.width, `${size.name} year day button width`).toBeGreaterThanOrEqual(32);
      expect(btnBox!.height, `${size.name} year day button height`).toBeGreaterThanOrEqual(34);
    } else {
      expect(btnBox!.width, `${size.name} year day button desktop width`).toBe(28);
      expect(btnBox!.height, `${size.name} year day button desktop height`).toBe(28);
    }
    expect(await dayBtn.evaluate((el) => el.classList.contains("busy"))).toBe(true);

    if (size.hasTouch) await dayBtn.tap();
    else await dayBtn.click();
    await p.locator('.day[data-date="2026-06-16"]').waitFor();
    await p.getByText("Overlapping Event Alpha With Long Title").first().waitFor();

    await p.context().close();
    page = undefined;
  }
});

test("agenda view keeps events, tasks and long titles readable and tappable at every size", async () => {
  await seedBusyCalendar();
  for (const size of SCREEN_SIZES) {
    const p = await openAtSize(size, "view=agenda&date=2026-06-16");
    await p.locator(".agenda-event").first().waitFor();
    await expectNoHorizontalPageScroll(p, `${size.name} agenda`);

    const metrics = await p.evaluate<{
      titleWidths: number[];
      eventHeights: number[];
      allInside: boolean;
    }>(`(() => {
      const titles = [...document.querySelectorAll(".agenda-title")].map(el => el.getBoundingClientRect());
      const events = [...document.querySelectorAll(".agenda-event")].map(el => el.getBoundingClientRect());
      const tasks = [...document.querySelectorAll(".agenda-task")].map(el => el.getBoundingClientRect());
      const allInside = [...events, ...tasks].every(r => r.left >= -0.5 && r.right <= window.innerWidth + 0.5);
      return {
        titleWidths: titles.map(r => r.width),
        eventHeights: events.map(r => r.height),
        allInside,
      };
    })()`);

    expect(metrics.allInside, `${size.name} agenda items fit`).toBe(true);
    expect(metrics.titleWidths.length).toBeGreaterThan(0);
    for (const w of metrics.titleWidths) {
      expect(w, `${size.name} agenda title width`).toBeGreaterThanOrEqual(140);
    }
    for (const h of metrics.eventHeights) {
      expect(h, `${size.name} agenda event tap height`).toBeGreaterThanOrEqual(40);
    }

    await p.context().close();
    page = undefined;
  }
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
  const shared = await ok(ben, "POST", "/calendars", { name: "Family", description: "Household shared plans" });
  await ok(ben, "POST", `/calendars/${shared.id}/shares`, { username: "ana", role: "viewer" });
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

    // 6b. SharedCalendarDialog + Leave alertdialog (in sidebar)
    await openSidebarIfClosed(p);
    await p.getByRole("button", { name: "Settings for Family" }).click();
    const sharedCalDialog = p.getByRole("dialog", { name: "Calendar settings" });
    await sharedCalDialog.waitFor();
    await expectInsideWindow(p, sharedCalDialog, size, `${size.name} SharedCalendarDialog`);
    if (size.width >= 1280) {
      await expect.poll(async () => (await sharedCalDialog.boundingBox())!.width).toBeCloseTo(480, 0);
    }
    await sharedCalDialog.getByRole("button", { name: "Leave" }).click();
    const leaveConfirm = p.getByRole("alertdialog");
    await leaveConfirm.waitFor();
    await expectInsideWindow(p, leaveConfirm, size, `${size.name} SharedCalendarDialog leave alertdialog`);
    await p.keyboard.press("Escape");
    await leaveConfirm.waitFor({ state: "detached" });
    await p.keyboard.press("Escape");
    await sharedCalDialog.waitFor({ state: "detached" });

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

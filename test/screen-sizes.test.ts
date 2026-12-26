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

async function openAtSize(size: (typeof SCREEN_SIZES)[number], query = "view=week&date=2026-06-16"): Promise<Page> {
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

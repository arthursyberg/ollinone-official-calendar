import type { Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { ok } from "./harness/people.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Main tasks end-to-end with touch alone (320px), with the keyboard alone
// (1280px, focus always visible), and without hover-only controls or text.

function eventually<T>(fn: () => T | Promise<T>) {
  return expect.poll(fn, { timeout: 15_000, interval: 50 });
}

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
  hub.addUser("ben");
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

test("calendar actions, description, and shared owner are visible without hovering", async () => {
  await ok(ana, "POST", "/calendars", { name: "Work", description: "Household schedule" });
  const ben = calendar.browser();
  await signIn(calendar, hub, ben, "ben");
  const shared = await ok(ben, "POST", "/calendars", { name: "Family", description: "Ben's plan" });
  await ok(ben, "POST", `/calendars/${shared.id}/shares`, { username: "ana", role: "viewer" });

  const opened = await openPage(chromium, calendar, {
    signedIn: ana,
    timezoneId: ZONE,
    context: { viewport: { width: 1280, height: 800 } },
  });
  page = opened.page;
  await page.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-16`);
  await page.locator("[data-view]").waitFor();

  // Descriptions and shared calendar owner are visible in the calendar list, not hidden in hover tooltips.
  await page.getByText("Household schedule").waitFor({ state: "visible", timeout: 2000 });
  await page.getByText("Ben's plan").waitFor({ state: "visible", timeout: 2000 });
  await page.getByText("from ben").waitFor({ state: "visible", timeout: 2000 });

  // Calendar action buttons are visible (opacity > 0) without hovering the row.
  await page.getByRole("button", { name: "Settings for Work" }).waitFor({ state: "visible" });
  const opacity = await page.evaluate<number>(
    `(() => {
      const btn = document.querySelector('[aria-label="Settings for Work"]');
      const actions = btn?.closest('.calendar-actions');
      return actions ? Number(getComputedStyle(actions).opacity) : 0;
    })()`,
  );
  expect(opacity).toBeGreaterThan(0);
});

test("touch alone at 320px: sign in, add event, invite + answer, edit one of series, share calendar, tick task, search", async () => {
  // Ben signs in once so Calendar knows him; seed a repeating event and a task for Ana.
  const ben = calendar.browser();
  await signIn(calendar, hub, ben, "ben");
  await ok(ben, "PATCH", "/me", { timeZone: ZONE });
  await ok(ana, "POST", "/events", {
    title: "Standup",
    start: "2026-06-16T09:00:00+02:00",
    end: "2026-06-16T09:30:00+02:00",
    timeZone: ZONE,
    rrule: "FREQ=WEEKLY;COUNT=3",
  });
  await ok(ana, "POST", "/tasks", { title: "Pay rent" });

  // 1. Sign in with touch alone at 320x568.
  const opened = await openPage(chromium, calendar, {
    signedIn: "nobody",
    timezoneId: ZONE,
    context: { viewport: { width: 320, height: 568 }, hasTouch: true },
  });
  page = opened.page;
  await page.goto(`${calendar.config.appUrl}/?view=day&date=2026-06-16`);
  await page.getByRole("textbox").fill("ana");
  await page.getByRole("button", { name: "Sign in" }).tap();
  await page.locator("[data-view]").waitFor();
  await page.goto(`${calendar.config.appUrl}/?view=day&date=2026-06-16`);
  await page.locator("[data-view]").waitFor();

  // 2. Add an event.
  await page.getByRole("button", { name: "New event" }).tap();
  const newDialog = page.getByRole("dialog", { name: "New event" });
  await newDialog.getByRole("textbox", { name: "Title" }).fill("Dentist");
  await newDialog.getByRole("button", { name: "Save" }).tap();
  await newDialog.waitFor({ state: "detached" });

  const dentist = page.getByRole("main").getByRole("button", { name: /^Dentist,/ });
  await dentist.waitFor({ state: "visible" });

  // 3. Invite someone (Ben) who answers.
  await dentist.tap();
  const editDentist = page.getByRole("dialog", { name: "Edit event" });
  await editDentist.getByRole("combobox", { name: "Invite" }).fill("ben");
  await editDentist.getByRole("button", { name: "Invite" }).tap();
  await editDentist.getByText("Not answered").waitFor({ state: "visible" });
  await editDentist.getByRole("button", { name: "Save" }).tap();
  await editDentist.waitFor({ state: "detached" });

  // Ben answers via his own touch session at 320px.
  const benOpened = await openPage(chromium, calendar, {
    signedIn: ben,
    timezoneId: ZONE,
    context: { viewport: { width: 320, height: 568 }, hasTouch: true },
  });
  try {
    const benPage = benOpened.page;
    await benPage.goto(`${calendar.config.appUrl}/?view=day&date=2026-06-16`);
    await benPage.locator("[data-view]").waitFor();
    await benPage.getByRole("main").getByRole("button", { name: /^Dentist,/ }).tap();
    const details = benPage.getByRole("dialog", { name: "Dentist" });
    await details.getByRole("button", { name: "Yes" }).tap();
    await eventually(() => details.getByRole("button", { name: "Yes" }).getAttribute("aria-pressed")).toBe("true");
  } finally {
    await benOpened.context.close();
  }

  // Ana sees Ben's answer.
  await dentist.tap();
  const afterAnswer = page.getByRole("dialog", { name: "Edit event" });
  await eventually(async () => {
    const text = await afterAnswer.getByRole("list", { name: "Guest list" }).textContent();
    return text?.includes("Yes") ?? false;
  }).toBe(true);
  await afterAnswer.getByRole("button", { name: "Cancel" }).tap();
  await afterAnswer.waitFor({ state: "detached" });

  // 4. Change one of a repeating series.
  await page.getByRole("main").getByRole("button", { name: /^Standup,/ }).tap();
  const editStandup = page.getByRole("dialog", { name: "Edit event" });
  await editStandup.getByRole("textbox", { name: "Title" }).fill("Standup moved");
  await editStandup.getByRole("button", { name: "Save" }).tap();
  const scope = page.getByRole("dialog", { name: "Edit repeating event" });
  await scope.getByRole("radio", { name: "This event" }).tap();
  await scope.getByRole("button", { name: "OK" }).tap();
  await scope.waitFor({ state: "detached" });
  await page.getByRole("main").getByRole("button", { name: /^Standup moved,/ }).waitFor({ state: "visible" });

  // Next week's occurrence is still "Standup".
  await page.getByRole("combobox", { name: "View" }).selectOption("week");
  await page.getByRole("button", { name: "Next week" }).tap();
  await page.getByRole("main").getByRole("button", { name: /^Standup,/ }).waitFor({ state: "visible" });

  // 5. Share a calendar (via Menu drawer -> Settings for ana).
  await page.getByRole("button", { name: "Menu" }).tap();
  await page.getByRole("button", { name: "Settings for ana" }).tap();
  const calDialog = page.getByRole("dialog", { name: "Calendar settings" });
  await calDialog.getByRole("combobox", { name: "Share with" }).fill("ben");
  await calDialog.getByRole("button", { name: "Share" }).tap();
  await calDialog.getByRole("button", { name: "Stop sharing with ben" }).waitFor({ state: "visible" });
  await calDialog.getByRole("button", { name: "Cancel" }).tap();
  await calDialog.waitFor({ state: "detached" });

  // 6. Tick off a task.
  await page.getByRole("button", { name: "Menu" }).tap();
  const taskBox = page.getByRole("checkbox", { name: "Pay rent" });
  await taskBox.tap();
  await eventually(() => taskBox.isChecked()).toBe(true);
  await page.getByRole("button", { name: "Close menu" }).tap();

  // 7. Search.
  await page.getByRole("button", { name: "Search events" }).tap();
  const search = page.getByRole("searchbox", { name: "Search events" });
  await search.fill("Dentist");
  await search.press("Enter");
  const results = page.getByRole("region", { name: "Search results" });
  await results.getByRole("button", { name: /^Dentist,/ }).tap();
  await page.getByRole("dialog", { name: "Edit event" }).waitFor({ state: "visible" });
});

interface FocusInfo {
  ok: boolean;
  tag: string;
  type: string;
  cls: string;
  label: string;
  isFocusVisible: boolean;
  outline: string;
  boxShadow: string;
}

async function expectFocusVisible(p: Page) {
  let info: FocusInfo = { ok: false, tag: "BODY", type: "", cls: "", label: "", isFocusVisible: false, outline: "", boxShadow: "" };
  try {
    await expect
      .poll(
        async () => {
          info = await p.evaluate<FocusInfo>(
            `(() => {
              const el = document.activeElement;
              if (!el || el === document.body || el === document.documentElement) {
                return { ok: false, tag: "BODY", type: "", cls: "", label: "", isFocusVisible: false, outline: "", boxShadow: "" };
              }
              const host = el.matches('.kinds input, .weekdays input, .days input, .theme-choice input') ? el.closest('label') || el : el;
              const style = getComputedStyle(host);
              const hasOutline = style.outlineStyle !== "none" && style.outlineWidth !== "0px";
              // Check that boxShadow has a non-zero spread/blur (not just an inset 3px 0 0 edge bar).
              const hasFocusRing =
                style.boxShadow !== "none" &&
                style.boxShadow !== "rgb(0, 0, 0) 0px 0px 0px 0px" &&
                style.boxShadow.includes("4px");
              const rect = host.getBoundingClientRect();
              return {
                ok: (hasOutline || hasFocusRing) && rect.width > 0 && rect.height > 0,
                tag: el.tagName,
                type: el.getAttribute("type") || "",
                cls: String(el.className),
                label: el.getAttribute("aria-label") || (host.textContent || "").trim().slice(0, 30) || "",
                isFocusVisible: el.matches(":focus-visible"),
                outline: style.outlineStyle + " " + style.outlineWidth,
                boxShadow: style.boxShadow,
              };
            })()`,
          );
          return info.ok;
        },
        { timeout: 1_000, interval: 30 },
      )
      .toBe(true);
  } catch {
    expect(
      info.ok,
      `Focus not visible on ${info.tag}[type=${info.type}].${info.cls} (${info.label}): focus-visible=${info.isFocusVisible}, outline=${info.outline}, boxShadow=${info.boxShadow}`,
    ).toBe(true);
  }
}

/** Presses Tab (or Shift+Tab) until `target` has focus, verifying visible focus at every stop. */
async function tabTo(p: Page, target: Locator, direction: "Tab" | "Shift+Tab" = "Tab", maxSteps = 80) {
  for (let i = 0; i < maxSteps; i++) {
    if (await target.evaluate((el) => el.matches(":focus")).catch(() => false)) {
      await expectFocusVisible(p);
      return;
    }
    await p.keyboard.press(direction);
    await expectFocusVisible(p);
  }
  throw new Error(`Did not reach target within ${maxSteps} ${direction} presses`);
}

test("keyboard alone at 1280px: sign in, add event, invite + answer, edit one of series, share calendar, tick task, search, with focus always visible", async () => {
  const ben = calendar.browser();
  await signIn(calendar, hub, ben, "ben");
  await ok(ben, "PATCH", "/me", { timeZone: ZONE });
  await ok(ana, "POST", "/events", {
    title: "Standup",
    start: "2026-06-16T09:00:00+02:00",
    end: "2026-06-16T09:30:00+02:00",
    timeZone: ZONE,
    rrule: "FREQ=WEEKLY;COUNT=3",
  });
  await ok(ana, "POST", "/events", {
    title: "Offsite",
    allDay: true,
    start: "2026-06-16",
    end: "2026-06-17",
    timeZone: ZONE,
  });
  await ok(ana, "POST", "/tasks", { title: "Pay rent" });

  // 1. Sign in with keyboard alone at 1280x800.
  const opened = await openPage(chromium, calendar, {
    signedIn: "nobody",
    timezoneId: ZONE,
    context: { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" },
  });
  page = opened.page;
  await page.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-16`);
  await tabTo(page, page.getByRole("textbox"));
  await page.keyboard.type("ana");
  await tabTo(page, page.getByRole("button", { name: "Sign in" }));
  await page.keyboard.press("Enter");
  await page.locator("[data-view]").waitFor();
  await page.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-16`);
  await page.locator("[data-view]").waitFor();

  // Verify focus is visible on the active view button and all-day event too.
  await tabTo(page, page.getByRole("button", { name: "Week", exact: true }));
  await tabTo(page, page.getByRole("main").getByRole("button", { name: /^Offsite,/ }));

  // 2. Add an event.
  await tabTo(page, page.getByRole("button", { name: /New event/ }), "Shift+Tab");
  await page.keyboard.press("Enter");
  const newDialog = page.getByRole("dialog", { name: "New event" });
  await newDialog.waitFor({ state: "visible" });
  await page.keyboard.type("Dentist");
  await tabTo(page, newDialog.getByRole("button", { name: "Save" }));
  await page.keyboard.press("Enter");
  await newDialog.waitFor({ state: "detached" });

  const dentist = page.getByRole("main").getByRole("button", { name: /^Dentist,/ });
  await dentist.waitFor({ state: "visible" });

  // 3. Invite someone (Ben) who answers.
  await tabTo(page, dentist);
  await page.keyboard.press("Enter");
  const editDentist = page.getByRole("dialog", { name: "Edit event" });
  await tabTo(page, editDentist.getByRole("combobox", { name: "Invite" }));
  await page.keyboard.type("ben");
  await page.keyboard.press("Enter");
  await editDentist.getByText("Not answered").waitFor({ state: "visible" });
  await tabTo(page, editDentist.getByRole("button", { name: "Save" }));
  await page.keyboard.press("Enter");
  await editDentist.waitFor({ state: "detached" });

  // Ben answers via his own keyboard session at 1280px.
  const benOpened = await openPage(chromium, calendar, {
    signedIn: ben,
    timezoneId: ZONE,
    context: { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" },
  });
  try {
    const benPage = benOpened.page;
    await benPage.goto(`${calendar.config.appUrl}/?view=week&date=2026-06-16`);
    await benPage.locator("[data-view]").waitFor();
    await tabTo(benPage, benPage.getByRole("main").getByRole("button", { name: /^Dentist,/ }));
    await benPage.keyboard.press("Enter");
    const details = benPage.getByRole("dialog", { name: "Dentist" });
    await tabTo(benPage, details.getByRole("button", { name: "Yes" }));
    await benPage.keyboard.press("Enter");
    await eventually(() => details.getByRole("button", { name: "Yes" }).getAttribute("aria-pressed")).toBe("true");
  } finally {
    await benOpened.context.close();
  }

  // Ana sees Ben's answer.
  await tabTo(page, dentist);
  await page.keyboard.press("Enter");
  const afterAnswer = page.getByRole("dialog", { name: "Edit event" });
  await eventually(async () => {
    const text = await afterAnswer.getByRole("list", { name: "Guest list" }).textContent();
    return text?.includes("Yes") ?? false;
  }).toBe(true);
  await page.keyboard.press("Escape");
  await afterAnswer.waitFor({ state: "detached" });

  // 4. Change one of a repeating series.
  await tabTo(page, page.getByRole("main").getByRole("button", { name: /^Standup,/ }));
  await page.keyboard.press("Enter");
  const editStandup = page.getByRole("dialog", { name: "Edit event" });
  await tabTo(page, editStandup.getByRole("textbox", { name: "Title" }), "Shift+Tab");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Standup moved");
  await tabTo(page, editStandup.getByRole("button", { name: "Save" }));
  await page.keyboard.press("Enter");
  const scope = page.getByRole("dialog", { name: "Edit repeating event" });
  await scope.waitFor({ state: "visible" });
  await tabTo(page, scope.getByRole("button", { name: "OK" }));
  await page.keyboard.press("Enter");
  await scope.waitFor({ state: "detached" });
  await page.getByRole("main").getByRole("button", { name: /^Standup moved,/ }).waitFor({ state: "visible" });

  await tabTo(page, page.getByRole("button", { name: "Next week" }), "Shift+Tab");
  await page.keyboard.press("Enter");
  await page.getByRole("main").getByRole("button", { name: /^Standup,/ }).waitFor({ state: "visible" });

  // 5. Share a calendar.
  await tabTo(page, page.getByRole("button", { name: "Settings for ana" }), "Shift+Tab");
  await page.keyboard.press("Enter");
  const calDialog = page.getByRole("dialog", { name: "Calendar settings" });
  await tabTo(page, calDialog.getByRole("combobox", { name: "Share with" }));
  await page.keyboard.type("ben");
  await page.keyboard.press("Enter");
  await calDialog.getByRole("button", { name: "Stop sharing with ben" }).waitFor({ state: "visible" });
  await page.keyboard.press("Escape");
  await calDialog.waitFor({ state: "detached" });

  // 6. Tick off a task.
  const taskBox = page.getByRole("checkbox", { name: "Pay rent" });
  await tabTo(page, taskBox);
  await page.keyboard.press("Space");
  await eventually(() => taskBox.isChecked()).toBe(true);

  // 7. Search.
  const search = page.getByRole("searchbox", { name: "Search events" });
  await tabTo(page, search);
  await page.keyboard.type("Dentist");
  await page.keyboard.press("Enter");
  const results = page.getByRole("region", { name: "Search results" });
  const firstResult = results.getByRole("button", { name: /^Dentist,/ });
  await firstResult.waitFor({ state: "visible" });
  await tabTo(page, firstResult);
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Edit event" }).waitFor({ state: "visible" });

  // Deleting an event in Month view returns focus to the view root when the opener disappears.
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Edit event" }).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Month", exact: true }).click();
  await page.locator(".month[data-view]").waitFor();
  await page.getByRole("main").getByRole("button", { name: /^Dentist,/ }).focus();
  await page.keyboard.press("Enter");
  const editDentistInMonth = page.getByRole("dialog", { name: "Edit event" });
  await editDentistInMonth.waitFor({ state: "visible" });
  await editDentistInMonth.getByRole("button", { name: "Delete" }).click();
  await editDentistInMonth.waitFor({ state: "detached" });
  await eventually(() => page!.evaluate<boolean>('Boolean(document.activeElement?.matches("[data-view]"))')).toBe(true);
});

import { createRequire } from "node:module";
import type { BrowserContextOptions, Browser as Chromium, Locator, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startRecordingSmtpServer, type RecordingSmtpServer } from "./harness/smtp.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Polish, in a real browser: dark mode, the phone layout, locale formats,
// the string catalog, and automated accessibility checks (axe-core) on
// every view and dialog.

function eventually<T>(fn: () => T | Promise<T>) {
  return expect.poll(fn, { timeout: 15_000, interval: 50 });
}

const AXE = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const ZONE = "Europe/Prague"; // UTC+2 in June

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let ana: Browser;
let page: Page | undefined;
let smtp: RecordingSmtpServer;

beforeAll(async () => {
  chromium = await launchChromium();
});

afterAll(async () => {
  await chromium?.close();
});

beforeEach(async () => {
  hub = await startStandInHub();
  // Mail is set up, so the event dialog offers inviting by email (#18).
  smtp = await startRecordingSmtpServer();
  calendar = await startCalendar({ hub, database: await createTestDatabase(), config: { smtp: { host: smtp.host, port: smtp.port, from: "calendar@hub.test" } } });
  await calendar.ready;
  hub.addUser("ana");
  ana = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
  await api(ana, "PATCH", "/me", { timeZone: ZONE });
});

afterEach(async () => {
  await page?.context().close();
  page = undefined;
  await calendar?.stop();
  await hub?.stop();
  await smtp?.stop();
});

async function api(who: Browser, method: string, path: string, body?: unknown) {
  const res = await who.json(method, `${calendar.config.appUrl}/api${path}`, body);
  expect(res.status, `${method} ${path}: ${res.body}`).toBeLessThan(300);
  return JSON.parse(res.body || "null");
}

async function newPage(options: { locale?: string; context?: BrowserContextOptions; pseudo?: boolean } = {}): Promise<Page> {
  const opened = await openPage(chromium, calendar, { signedIn: ana, timezoneId: ZONE, locale: options.locale, context: options.context });
  if (options.pseudo) await opened.context.addInitScript(() => localStorage.setItem("calendar.pseudoLocale", "1"));
  page = opened.page;
  return page;
}

async function open(p: Page, query: string) {
  await p.goto(`${calendar.config.appUrl}/?${query}`);
  await p.locator("[data-view]").waitFor();
}

/** An accessible name, whether or not the pseudo-locale wraps it in ⟦ ⟧. */
function named(text: string): RegExp {
  return new RegExp(`^⟦?${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}⟧?$`);
}

function background(p: Page): Promise<string> {
  return p.evaluate<string>("getComputedStyle(document.documentElement).backgroundColor");
}

/** Walking every view and dialog takes a while on a busy machine. */
const WALK_TIMEOUT_MS = 180_000;

const LIGHT = "rgb(255, 255, 255)";
const DARK = "rgb(31, 31, 31)";

test("dark mode follows the device, and Settings can override it on this device", async () => {
  const p = await newPage({ context: { colorScheme: "dark" } });
  await open(p, "view=week&date=2026-06-16");
  expect(await background(p)).toBe(DARK);

  await p.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = p.getByRole("dialog", { name: "Settings" });
  await settings.getByLabel("Appearance").selectOption("light");
  await eventually(() => background(p)).toBe(LIGHT);
  await settings.getByRole("button", { name: "Cancel" }).click();

  await p.reload();
  await p.locator("[data-view]").waitFor();
  expect(await background(p)).toBe(LIGHT);

  await p.getByRole("button", { name: "Settings", exact: true }).click();
  await p.getByRole("dialog", { name: "Settings" }).getByLabel("Appearance").selectOption("system");
  await eventually(() => background(p)).toBe(DARK);
  await p.getByRole("dialog", { name: "Settings" }).getByLabel("Appearance").selectOption("dark");
  await p.emulateMedia({ colorScheme: "light" });
  await eventually(() => background(p)).toBe(DARK);
});

test("on a phone the day view opens, the sidebar is a drawer, and nothing scrolls sideways", async () => {
  await api(ana, "POST", "/events", { title: "Standup", start: new Date(Date.now() + 3600_000).toISOString(), end: new Date(Date.now() + 5400_000).toISOString(), timeZone: ZONE });
  const p = await newPage({ context: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } });
  await p.goto(`${calendar.config.appUrl}/`);
  await p.locator("[data-view]").waitFor();

  await expect(p.locator("main [data-date]").count()).resolves.toBe(1);
  expect(await p.evaluate<number>("document.documentElement.scrollWidth")).toBeLessThanOrEqual(375);

  const calendars = p.getByRole("navigation", { name: "Calendars" });
  expect(await calendars.isVisible()).toBe(false);
  await p.getByRole("button", { name: "Menu" }).tap();
  await calendars.waitFor();
  expect(await p.evaluate<number>("document.documentElement.scrollWidth")).toBeLessThanOrEqual(375);
  await p.getByRole("button", { name: "Menu" }).tap();
  await calendars.waitFor({ state: "hidden" });

  const event = p.getByRole("main").getByRole("button", { name: /^Standup,/ });
  await event.scrollIntoViewIfNeeded();
  await event.tap();
  const dialog = p.getByRole("dialog", { name: "Edit event" });
  await dialog.waitFor();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
});

test("dates, times and the first day of the week follow the browser's locale", async () => {
  await api(ana, "POST", "/events", { title: "Review", start: "2026-06-16T15:00:00+02:00", end: "2026-06-16T16:00:00+02:00", timeZone: ZONE });

  const us = await newPage({ locale: "en-US" });
  await open(us, "view=week&date=2026-06-16");
  await eventually(() => us.locator("main [data-date]").first().getAttribute("data-date")).toBe("2026-06-14");
  await us.getByRole("main").getByRole("button", { name: /^Review, 3:00\sPM/ }).waitFor();
  await us.context().close();

  const gb = await newPage({ locale: "en-GB" });
  await open(gb, "view=week&date=2026-06-16");
  await eventually(() => gb.locator("main [data-date]").first().getAttribute("data-date")).toBe("2026-06-15");
  await gb.getByRole("main").getByRole("button", { name: /^Review, 15:00/ }).waitFor();
});

/** Data the tests create: shown as it was written, not from the catalog. */
const DATA = ["ana", "ben", "Review", "Trip", "Lunch", "Room 1", "Pay rent", "Call bank", "Work", "Ben's", "Standup", "Planning", "Away", "Focus", "zoe@example.org", "Office hours", "Zoe Booker", "Ask me anything."];

/**
 * Two Users' data: ana's events, tasks and second calendar, and a
 * calendar ben shares with ana as a viewer, so every dialog can open;
 * ben is a guest of ana's Review (proposing a new time) and ana of ben's
 * Planning (unanswered); zoe@example.org, outside the Hub, is invited to
 * Review by email; ana has a booking page with a request from Zoe Booker.
 */
async function seed() {
  const review = await api(ana, "POST", "/events", { title: "Review", start: "2026-06-16T10:00:00+02:00", end: "2026-06-16T11:00:00+02:00", timeZone: ZONE, location: "Room 1", emailGuests: ["zoe@example.org"] });
  await api(ana, "PUT", `/events/${review.id}/reminders`, { reminders: [30] });
  await api(ana, "POST", "/events", { title: "Trip", allDay: true, start: "2026-06-17", end: "2026-06-19", timeZone: ZONE });
  // Out of office and focus time (#21) are labelled in the views.
  await api(ana, "POST", "/events", { title: "Away", kind: "outOfOffice", allDay: true, start: "2026-06-19", end: "2026-06-20", timeZone: ZONE });
  await api(ana, "POST", "/events", {
    title: "Focus",
    kind: "focusTime",
    silenceNotifications: true,
    start: "2026-06-18T13:00:00+02:00",
    end: "2026-06-18T15:00:00+02:00",
    timeZone: ZONE,
  });
  await api(ana, "POST", "/tasks", { title: "Pay rent", dueDate: "2026-06-16" });
  await api(ana, "POST", "/tasks", { title: "Call bank" });
  await api(ana, "POST", "/events", { title: "Standup", start: "2026-06-15T09:00:00+02:00", end: "2026-06-15T09:15:00+02:00", timeZone: ZONE, rrule: "FREQ=WEEKLY;COUNT=5" });
  await api(ana, "POST", "/calendars", { name: "Work" });
  hub.addUser("ben");
  const ben = calendar.browser();
  await signIn(calendar, hub, ben, "ben");
  await api(ben, "PATCH", "/me", { timeZone: ZONE });
  const shared = await api(ben, "POST", "/calendars", { name: "Ben's" });
  await api(ben, "POST", "/events", { calendarId: shared.id, title: "Lunch", start: "2026-06-16T12:00:00+02:00", end: "2026-06-16T13:00:00+02:00", timeZone: ZONE });
  await api(ben, "POST", `/calendars/${shared.id}/shares`, { username: "ana", role: "viewer" });
  await api(ana, "POST", `/events/${review.id}/guests`, { username: "ben" });
  await api(ben, "PUT", `/events/${review.id}/proposal`, { start: "2026-06-16T16:00:00+02:00", end: "2026-06-16T17:00:00+02:00" });
  await api(ben, "POST", "/events", { title: "Planning", start: "2026-06-16T14:00:00+02:00", end: "2026-06-16T15:00:00+02:00", timeZone: ZONE, guests: ["ana"] });
  // A booking page (#19) with a request waiting for ana's approval.
  const office = await api(ana, "POST", "/booking-pages", {
    title: "Office hours",
    description: "Ask me anything.",
    durations: [30, 60],
    windows: [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "12:00" })),
    horizonDays: 30,
    requiresApproval: true,
  });
  const booked = await calendar.browser().post(office.url, { start: "2026-06-22T08:00:00.000Z", duration: "30", name: "Zoe Booker", email: "zoe.booker@example.org" });
  expect(booked.status).toBe(200);
  booking = { page: office.url, slot: `${office.url}/slot?duration=30&start=2026-06-22T09:00:00.000Z`, link: booked.url };
}

/** The seeded booking page's public link, one slot's form, and the booker's link. */
let booking: { page: string; slot: string; link: string };

/**
 * Opens every view and dialog in turn and runs `check` at each, naming
 * where it is.
 */
async function everywhere(p: Page, check: (where: string) => Promise<void>) {
  for (const view of ["day", "week", "month", "year", "agenda", "custom"]) {
    await open(p, `view=${view}&date=2026-06-16`);
    await check(`${view} view`);
  }
  await open(p, "view=week&date=2026-06-16");
  const main = p.getByRole("main");
  const event = (title: string) => main.getByRole("button", { name: new RegExp(`^${title},`) }).first();
  await event("Lunch").waitFor();

  async function dialog(name: string, openIt: () => Promise<void>, inside?: (d: Locator) => Promise<void>) {
    await openIt();
    const d = p.getByRole("dialog", { name: named(name) });
    await d.waitFor();
    await check(`${name} dialog`);
    if (inside) await inside(d);
    await p.keyboard.press("Escape");
    await d.waitFor({ state: "detached" });
  }

  // Search results, and none found.
  const search = p.getByRole("searchbox");
  for (const query of ["Review", "nothing-matches"]) {
    await search.fill(query);
    await search.press("Enter");
    const results = p.getByRole("region", { name: named("Search results") });
    await results.waitFor();
    await (query === "Review" ? results.getByRole("button", { name: /^Review,/ }) : results.locator(".empty")).waitFor();
    await check(`search results for ${query}`);
    await search.press("Escape");
    await results.waitFor({ state: "detached" });
  }
  await search.fill("");
  await search.blur();

  // The quick add preview.
  const quick = p.getByRole("textbox", { name: named("Quick add") });
  await quick.fill("Lunch Fri 1pm weekly");
  const preview = p.getByRole("region", { name: named("Quick add preview") });
  await preview.getByText("Lunch").waitFor();
  await check("quick add preview");
  await quick.press("Escape");
  await preview.waitFor({ state: "detached" });
  await quick.blur();

  await dialog("New event", () => p.keyboard.press("c"), async (d) => {
    // Out of office and focus time show fields of their own.
    for (const kind of ["outOfOffice", "focusTime"]) {
      await d.getByLabel(/^⟦?Type/).selectOption(kind);
      await check(`new ${kind} dialog`);
    }
  });
  // Find a time over Review's guest (ben).
  await dialog("Edit event", () => event("Review").click(), async (d) => {
    await d.getByRole("button", { name: named("Find a time") }).click();
    const finder = p.getByRole("dialog", { name: named("Find a time") });
    await finder.getByRole("list", { name: named("Suggested times") }).waitFor();
    await check("find a time dialog");
    await p.keyboard.press("Escape");
    await finder.waitFor({ state: "detached" });
  });
  await dialog("Edit event", () => event("Standup").click(), async (d) => {
    await d.getByRole("button", { name: named("Delete") }).click();
    const scope = p.getByRole("dialog", { name: named("Delete repeating event") });
    await scope.waitFor();
    await check("repeating event scope dialog");
    await scope.getByRole("button", { name: named("Cancel") }).click();
    await scope.waitFor({ state: "detached" });
  });
  await dialog("Lunch", () => event("Lunch").click());
  // An invitation: answering, the guest list, and proposing a new time.
  await dialog("Planning", () => event("Planning").click(), async (d) => {
    await d.getByRole("button", { name: named("Propose a new time") }).click();
    await d.getByRole("form", { name: named("Propose a new time") }).waitFor();
    await check("propose a new time form");
  });
  await dialog("Settings", () => p.getByRole("button", { name: named("Settings") }).click());
  await dialog("Keyboard shortcuts", () => p.getByRole("button", { name: named("Keyboard shortcuts") }).click());
  await dialog("New calendar", () => p.getByRole("button", { name: named("New calendar") }).click());
  await dialog("Calendar settings", () => p.getByRole("button", { name: named("Settings for Work") }).click(), async (d) => {
    await d.getByRole("button", { name: named("Delete") }).click();
    const confirm = p.getByRole("alertdialog");
    await confirm.waitFor();
    await check("delete calendar confirmation");
    await p.keyboard.press("Escape");
    await confirm.waitFor({ state: "detached" });
  });
  await dialog("Calendar settings", () => p.getByRole("button", { name: named("Settings for Ben's") }).click(), async (d) => {
    await d.getByRole("button", { name: named("Leave") }).click();
    const confirm = p.getByRole("alertdialog");
    await confirm.waitFor();
    await check("leave calendar confirmation");
    await p.keyboard.press("Escape");
    await confirm.waitFor({ state: "detached" });
  });
  await dialog("New task", () => p.getByRole("button", { name: named("New task") }).click());
  await dialog("Edit task", () => p.getByRole("complementary").getByRole("button", { name: /^Call bank/ }).click());
  // Booking pages (#19): the sidebar with a request, a new page, and the seeded one with its confirmations.
  await p.getByRole("button", { name: named("Approve Zoe Booker's booking") }).waitFor();
  await check("booking requests");
  await dialog("New booking page", () => p.getByRole("button", { name: named("New booking page") }).click());
  await dialog("Booking page", () => p.getByRole("button", { name: named("Edit Office hours") }).click(), async (d) => {
    for (const [button, name] of [
      ["Reset link", "reset link confirmation"],
      ["Delete", "delete booking page confirmation"],
    ]) {
      await d.getByRole("button", { name: named(button!) }).click();
      const confirm = p.getByRole("alertdialog");
      await confirm.waitFor();
      await check(name!);
      await p.keyboard.press("Escape");
      await confirm.waitFor({ state: "detached" });
    }
  });

  // The status bar, after moving an event with the keyboard.
  await event("Review").focus();
  await p.keyboard.press("ArrowDown");
  await p.getByRole("status").getByRole("button", { name: named("Undo") }).waitFor();
  await check("status bar");

  // A reminder's in-page alert: Review (moved 15 minutes later above) reminds 30 minutes before.
  calendar.clock.set("2026-06-16T07:45:00Z");
  const alerts = p.getByRole("region", { name: named("Reminders") });
  await alerts.getByRole("alert").waitFor();
  await check("reminder alert");
  await alerts.getByRole("button", { name: named("Dismiss") }).click();
  await alerts.waitFor({ state: "detached" });
}

async function axeViolations(p: Page): Promise<string[]> {
  if (!(await p.evaluate<boolean>("typeof axe !== 'undefined'"))) await p.addScriptTag({ path: AXE });
  const results = await p.evaluate<{ id: string; help: string; nodes: { target: string[] }[] }[]>(
    "axe.run(document, { resultTypes: ['violations'] }).then((r) => r.violations.map((v) => ({ id: v.id, help: v.help, nodes: v.nodes.map((n) => ({ target: n.target })) })))",
  );
  return results.map((v) => `${v.id} (${v.help}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`every view and dialog passes automated accessibility checks (${colorScheme})`, async () => {
    await seed();
    const p = await newPage({ context: { colorScheme } });
    const found: string[] = [];
    await everywhere(p, async (where) => {
      for (const v of await axeViolations(p)) found.push(`${where}: ${v}`);
    });
    // The page an outside guest's RSVP link opens (server-rendered, no session), before and after answering.
    await eventually(() => smtp.to("zoe@example.org").length).toBeGreaterThanOrEqual(1);
    const link = /https:\/\/calendar\.hub\.test\/rsvp\/[A-Za-z0-9_-]+/.exec(smtp.to("zoe@example.org")[0]!.text)![0];
    const rsvp = (await openPage(chromium, calendar, { signedIn: "nobody", context: { colorScheme, bypassCSP: true } })).page;
    try {
      await rsvp.goto(link);
      for (const v of await axeViolations(rsvp)) found.push(`RSVP page: ${v}`);
      await rsvp.getByRole("button", { name: "Maybe" }).click();
      await rsvp.getByRole("status").getByText("You might go.").waitFor();
      for (const v of await axeViolations(rsvp)) found.push(`RSVP page, answered: ${v}`);
      // The public booking pages (#19): slots, one slot's form, a form sent without a name, the booker's link.
      await rsvp.goto(booking.page);
      for (const v of await axeViolations(rsvp)) found.push(`booking page: ${v}`);
      await rsvp.goto(booking.slot);
      for (const v of await axeViolations(rsvp)) found.push(`booking form: ${v}`);
      await rsvp.getByLabel("Your name").fill(" ");
      await rsvp.getByRole("button", { name: "Book" }).click();
      await rsvp.getByRole("alert").waitFor();
      for (const v of await axeViolations(rsvp)) found.push(`booking form, no name: ${v}`);
      await rsvp.goto(booking.link);
      for (const v of await axeViolations(rsvp)) found.push(`booking link: ${v}`);
    } finally {
      await rsvp.context().close();
    }
    expect(found).toEqual([]);
  }, WALK_TIMEOUT_MS);
}

test("every string on every view and dialog comes from the catalog", async () => {
  await seed();
  // The pseudo-locale wraps each catalog message in ⟦ ⟧; Arabic makes the
  // browser's own dates and numbers non-Latin. Any Latin letters left are
  // either the test's data or a string that skipped the catalog.
  const p = await newPage({ locale: "ar-EG", pseudo: true });
  const found = new Set<string>();
  await everywhere(p, async (where) => {
    const texts = await p.evaluate<string[]>(`(() => {
      const out = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.parentElement && !n.parentElement.closest("script, style, kbd")) out.push(n.textContent);
      }
      for (const el of document.body.querySelectorAll("[aria-label], [placeholder], [title], [alt]")) {
        for (const a of ["aria-label", "placeholder", "title", "alt"]) if (el.hasAttribute(a)) out.push(el.getAttribute(a));
      }
      out.push(document.title);
      return out;
    })()`);
    for (const text of texts) {
      // Time zone names (IANA ids, shown with spaces for underscores) are data too.
      if (/^\s*([A-Z][A-Za-z_ -]*(\/[A-Za-z0-9_ +-]+)+|UTC)\s*$/.test(text)) continue;
      // Messages nest (one filled into another): drop the innermost until none are left.
      let rest = text;
      for (let prev = ""; prev !== rest; ) [prev, rest] = [rest, rest.replace(/⟦[^⟦⟧]*⟧/g, " ")];
      for (const data of DATA) rest = rest.split(data).join(" ");
      if (/[A-Za-z]/.test(rest)) found.add(`${where}: ${JSON.stringify(text)}`);
    }
  });
  expect([...found]).toEqual([]);
}, WALK_TIMEOUT_MS);

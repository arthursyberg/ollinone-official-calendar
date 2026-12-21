import type { Browser as Chromium, Page } from "playwright";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startRecordingSmtpServer, type RecordingSmtpServer } from "./harness/smtp.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Guests outside the Hub (#18), in a real browser: the organizer invites
// by email from the event dialog, and the guest answers on the link's page.

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
let smtp: RecordingSmtpServer;
const pages: Page[] = [];

const ZONE = "Europe/Prague";

beforeAll(async () => {
  chromium = await launchChromium();
});

afterAll(async () => {
  await chromium?.close();
});

async function start(mail: boolean) {
  hub = await startStandInHub();
  smtp = await startRecordingSmtpServer();
  calendar = await startCalendar({
    hub,
    database: await createTestDatabase(),
    config: mail ? { smtp: { host: smtp.host, port: smtp.port, from: "calendar@hub.test" } } : {},
  });
  await calendar.ready;
}

afterEach(async () => {
  for (const p of pages.splice(0)) await p.context().close();
  await calendar?.stop();
  await hub?.stop();
  await smtp?.stop();
});

async function signedIn(username: string): Promise<Browser> {
  hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  await browser.json("PATCH", `${calendar.config.appUrl}/api/me`, { timeZone: ZONE });
  return browser;
}

async function createEvent(who: Browser, fields: Record<string, unknown> = {}) {
  const res = await who.json("POST", `${calendar.config.appUrl}/api/events`, {
    title: "Planning",
    start: "2026-06-16T10:00:00+02:00",
    end: "2026-06-16T11:00:00+02:00",
    timeZone: ZONE,
    ...fields,
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as { id: string };
}

async function emailGuests(who: Browser, id: string): Promise<[string, string][]> {
  const event = JSON.parse((await who.json("GET", `${calendar.config.appUrl}/api/events/${id}`)).body) as { emailGuests: { email: string; response: string }[] };
  return event.emailGuests.map((g) => [g.email, g.response]);
}

async function openWeek(who: Browser): Promise<Page> {
  const { page } = await openPage(chromium, calendar, { signedIn: who, timezoneId: ZONE });
  pages.push(page);
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();
  return page;
}

async function linkFor(address: string, n = 1): Promise<string> {
  await expect.poll(() => smtp.to(address).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(n);
  return /https:\/\/calendar\.hub\.test\/rsvp\/[A-Za-z0-9_-]+/.exec(smtp.to(address)[n - 1]!.text)![0];
}

test("the organizer invites someone by email from the event dialog; they answer on the link's page without signing in", async () => {
  await start(true);
  const ana = await signedIn("ana");
  const planning = await createEvent(ana);

  const anas = await openWeek(ana);
  await anas.getByRole("button", { name: /^Planning/ }).click();
  const dialog = anas.getByRole("dialog", { name: "Edit event" });
  await dialog.getByRole("textbox", { name: "Invite by email" }).fill("not an address");
  await dialog.getByRole("button", { name: "Invite by email" }).click();
  await dialog.getByRole("alert").getByText("That doesn't look like an email address.").waitFor();
  await dialog.getByRole("textbox", { name: "Invite by email" }).fill("Zoe@Example.org");
  await dialog.getByRole("textbox", { name: "Invite by email" }).press("Enter");
  await expect.poll(() => dialog.getByRole("list", { name: "Guest list" }).textContent()).toMatch(/zoe@example\.org.*Not answered/);
  await expect.poll(() => emailGuests(ana, planning.id)).toEqual([["zoe@example.org", "needsAction"]]);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // Zoe has no session at all.
  const { page: zoes } = await openPage(chromium, calendar, { signedIn: "nobody", timezoneId: "America/New_York" });
  pages.push(zoes);
  const link = await linkFor("zoe@example.org");
  await zoes.goto(link);
  expect(zoes.url()).toBe(link);
  await zoes.getByRole("heading", { name: "Planning", level: 1 }).waitFor();
  await zoes.getByRole("button", { name: "Yes" }).click();
  await zoes.getByRole("status").getByText("You're going.").waitFor();
  expect(await zoes.getByRole("button", { name: "Yes" }).getAttribute("aria-pressed")).toBe("true");
  await expect.poll(() => emailGuests(ana, planning.id)).toEqual([["zoe@example.org", "accepted"]]);

  // The organizer's open dialog shows the answer, and removes her.
  await anas.getByRole("button", { name: /^Planning/ }).click();
  await expect.poll(() => dialog.getByRole("list", { name: "Guest list" }).textContent()).toMatch(/zoe@example\.org.*Yes/);
  await dialog.getByRole("button", { name: "Remove zoe@example.org" }).click();
  await expect.poll(() => emailGuests(ana, planning.id)).toEqual([]);
  await expect.poll(() => smtp.to("zoe@example.org").map((m) => m.subject), { timeout: 10_000 }).toEqual(["Invitation: Planning", "Uninvited: Planning"]);
});

test("a new event's guests invited by email are emailed once it's saved", async () => {
  await start(true);
  const ana = await signedIn("ana");
  const anas = await openWeek(ana);

  await anas.keyboard.press("c");
  const dialog = anas.getByRole("dialog", { name: "New event" });
  await dialog.getByLabel("Title").fill("Kickoff");
  await dialog.getByRole("textbox", { name: "Invite by email" }).fill("yan@example.org");
  await dialog.getByRole("button", { name: "Invite by email" }).click();
  await dialog.getByRole("list", { name: "Guest list" }).getByText("yan@example.org").waitFor();
  expect(smtp.messages).toEqual([]);
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "detached" });

  await linkFor("yan@example.org");
  expect(smtp.to("yan@example.org")[0]!.subject).toBe("Invitation: Kickoff");
});

test("without mail set up, the event dialog offers no inviting by email", async () => {
  await start(false);
  const ana = await signedIn("ana");
  await createEvent(ana);

  const anas = await openWeek(ana);
  await anas.getByRole("button", { name: /^Planning/ }).click();
  const dialog = anas.getByRole("dialog", { name: "Edit event" });
  await dialog.getByRole("combobox", { name: "Invite" }).waitFor();
  expect(await dialog.getByRole("textbox", { name: "Invite by email" }).count()).toBe(0);
});

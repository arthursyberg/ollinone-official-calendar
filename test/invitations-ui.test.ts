import type { Browser as Chromium, Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { launchChromium, openPage } from "./harness/real-browser.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Invitations, in a real browser.

let chromium: Chromium;
let hub: StandInHub;
let calendar: RunningCalendar;
const pages: Page[] = [];

const ZONE = "Europe/Prague";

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
});

afterEach(async () => {
  for (const p of pages.splice(0)) await p.context().close();
  await calendar?.stop();
  await hub?.stop();
});

interface Person {
  sub: string;
  browser: Browser;
}

interface EventJson {
  id: string;
  start: string;
  guests: { username: string; response: string; proposal: { start: string; end: string } | null }[];
}

async function signedIn(username: string): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  await browser.json("PATCH", `${calendar.config.appUrl}/api/me`, { timeZone: ZONE });
  return { sub, browser };
}

async function api(person: Person, method: string, path: string, body?: unknown) {
  return person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function createEvent(person: Person, fields: Record<string, unknown> = {}) {
  const res = await api(person, "POST", "/events", {
    title: "Planning",
    start: "2026-06-16T10:00:00+02:00",
    end: "2026-06-16T11:00:00+02:00",
    timeZone: ZONE,
    ...fields,
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as EventJson;
}

async function event(person: Person, id: string): Promise<EventJson> {
  return JSON.parse((await api(person, "GET", `/events/${id}`)).body);
}

async function openWeek(person: Person): Promise<Page> {
  const { page } = await openPage(chromium, calendar, { signedIn: person.browser, timezoneId: ZONE });
  pages.push(page);
  await page.goto(`${calendar.config.appUrl}/?date=2026-06-16`);
  await page.getByRole("grid").waitFor();
  return page;
}

test("the organizer invites a guest from the event dialog; the guest sees it unanswered and answers", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const planning = await createEvent(ana);

  const anas = await openWeek(ana);
  await anas.getByRole("button", { name: /^Planning/ }).click();
  const dialog = anas.getByRole("dialog", { name: "Edit event" });
  const invite = dialog.getByRole("combobox", { name: "Invite" });
  await invite.fill("be");
  await dialog.getByRole("option", { name: "ben", exact: true }).click();
  await dialog.getByRole("button", { name: "Invite", exact: true }).click();
  await expect.poll(async () => (await event(ana, planning.id)).guests.map((g) => [g.username, g.response])).toEqual([["ben", "needsAction"]]);
  await expect.poll(() => dialog.getByRole("list", { name: "Guest list" }).textContent()).toMatch(/ben.*Not answered/);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const bens = await openWeek(ben);
  const invitation = bens.getByRole("button", { name: /^Planning.*invitation, not answered/ });
  await invitation.click();
  const details = bens.getByRole("dialog", { name: "Planning" });
  expect(await details.textContent()).toMatch(/Organizer: ana/);
  await details.getByRole("button", { name: "Maybe" }).click();
  await expect.poll(() => details.getByRole("button", { name: "Maybe" }).getAttribute("aria-pressed")).toBe("true");
  await expect.poll(async () => (await event(ana, planning.id)).guests[0]?.response).toBe("tentative");
  // The view no longer calls it unanswered.
  await expect.poll(() => bens.getByRole("button", { name: /^Planning.*, maybe$/ }).count()).toBe(1);
});

test("a guest declines and removes the event from their calendar", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  await createEvent(ana, { guests: ["ben"] });

  const bens = await openWeek(ben);
  await bens.getByRole("button", { name: /^Planning/ }).click();
  const details = bens.getByRole("dialog", { name: "Planning" });
  await details.getByRole("button", { name: "No", exact: true }).click();
  await details.getByRole("button", { name: "Remove from my calendar" }).click();

  await expect.poll(() => bens.getByRole("button", { name: /^Planning/ }).count()).toBe(0);
});

test("a guest proposes a new time and the organizer accepts it", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const planning = await createEvent(ana, { guests: ["ben"] });

  const bens = await openWeek(ben);
  await bens.getByRole("button", { name: /^Planning/ }).click();
  const details = bens.getByRole("dialog", { name: "Planning" });
  await details.getByRole("button", { name: "Propose a new time" }).click();
  await details.getByLabel("New start").fill("2026-06-17T14:00");
  await details.getByLabel("New end").fill("2026-06-17T15:00");
  await details.getByRole("button", { name: "Send proposal" }).click();
  await expect.poll(async () => (await event(ana, planning.id)).guests[0]?.proposal).toEqual({
    start: "2026-06-17T12:00:00.000Z",
    end: "2026-06-17T13:00:00.000Z",
  });

  const anas = await openWeek(ana);
  await anas.getByRole("button", { name: /^Planning/ }).click();
  const dialog = anas.getByRole("dialog", { name: "Edit event" });
  expect(await dialog.getByRole("list", { name: "Guest list" }).textContent()).toMatch(/Proposed .*17.*14:00 – 15:00/);
  await dialog.getByRole("button", { name: "Accept ben's proposed time" }).click();

  await expect.poll(async () => (await event(ana, planning.id)).start).toBe("2026-06-17T12:00:00.000Z");
  await expect.poll(async () => (await event(ana, planning.id)).guests[0]?.response).toBe("accepted");
});

test("the organizer sets what guests may do; a guest allowed to change the event edits it", async () => {
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const planning = await createEvent(ana, { guests: ["ben"] });

  const anas = await openWeek(ana);
  await anas.getByRole("button", { name: /^Planning/ }).click();
  const dialog = anas.getByRole("dialog", { name: "Edit event" });
  await dialog.getByRole("checkbox", { name: "Change the event" }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => JSON.parse((await api(ana, "GET", `/events/${planning.id}`)).body).guestPermissions.modify).toBe(true);

  const bens = await openWeek(ben);
  await bens.getByRole("button", { name: /^Planning/ }).click();
  const guests = bens.getByRole("dialog", { name: "Edit event" });
  // Not where it lives, not the permissions, not deleting it.
  expect(await guests.getByLabel("Calendar", { exact: true }).count()).toBe(0);
  expect(await guests.getByRole("checkbox", { name: "Change the event" }).count()).toBe(0);
  expect(await guests.getByRole("button", { name: "Delete" }).count()).toBe(0);
  await guests.getByLabel("Title").fill("Planning (Ben's agenda)");
  await guests.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => JSON.parse((await api(ana, "GET", `/events/${planning.id}`)).body).title).toBe("Planning (Ben's agenda)");
});

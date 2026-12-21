import { afterEach, expect, test } from "vitest";
import { Browser, type Page } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startRecordingSmtpServer, type Mail, type RecordingSmtpServer } from "./harness/smtp.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Booking pages (#19): a User publishes a page with durations, weekly
// availability windows, buffers, minimum notice and a horizon; anyone with
// the link books a free slot without signing in.
//
// The clock starts on Monday 2026-06-15 at 09:00 UTC (11:00 in Prague).

let hub: StandInHub;
let calendar: RunningCalendar;
let smtp: RecordingSmtpServer;

async function start(options: { mail?: boolean } = {}) {
  hub = await startStandInHub();
  smtp = await startRecordingSmtpServer();
  calendar = await startCalendar({
    hub,
    database: await createTestDatabase(),
    config: options.mail ? { smtp: { host: smtp.host, port: smtp.port, from: "Calendar <calendar@hub.test>" } } : {},
  });
  await calendar.ready;
}

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
  await smtp?.stop();
});

interface Person {
  sub: string;
  username: string;
  browser: Browser;
}

interface BookingPageJson {
  id: string;
  title: string;
  url: string;
  enabled: boolean;
  requiresApproval: boolean;
  calendarId: string;
  calendarIds: string[];
}

interface BookingJson {
  id: string;
  pageId: string;
  pageTitle: string;
  start: string;
  end: string;
  name: string;
  email: string | null;
  note: string;
  status: string;
  eventId: string | null;
}

function api(person: Person, method: string, path: string, body?: unknown) {
  return person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function signedIn(username: string, timeZone = "Europe/Prague"): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  const person = { sub, username, browser };
  await api(person, "PATCH", "/me", { timeZone });
  return person;
}

async function defaultCalendar(person: Person): Promise<string> {
  const res = await api(person, "GET", "/calendars");
  const { calendars } = JSON.parse(res.body) as { calendars: { id: string; isDefault: boolean }[] };
  return calendars.find((c) => c.isDefault)!.id;
}

const WEEKDAYS_9_TO_12 = [1, 2, 3, 4, 5].map((day) => ({ day, start: "09:00", end: "12:00" }));

async function createPage(person: Person, fields: Record<string, unknown> = {}): Promise<BookingPageJson> {
  const res = await api(person, "POST", "/booking-pages", {
    title: "An hour with Ana",
    durations: [60],
    windows: WEEKDAYS_9_TO_12,
    timeZone: "Europe/Prague",
    minimumNotice: 120,
    horizonDays: 7,
    ...fields,
  });
  expect(res.status, res.body).toBe(201);
  return JSON.parse(res.body) as BookingPageJson;
}

async function createEvent(person: Person, fields: Record<string, unknown>) {
  const res = await api(person, "POST", "/events", { title: "Busy thing", timeZone: "Europe/Prague", ...fields });
  expect(res.status, res.body).toBe(201);
  return JSON.parse(res.body) as { id: string; title: string; start: string; end: string; calendarId: string };
}

/** A booker: a browser with no session at all. */
function booker(): Browser {
  return calendar.browser();
}

/** The starts (UTC instants) of the slots a booking page offers. */
function slotStarts(page: Page): string[] {
  return [...page.body.matchAll(/[?&]amp;start=([^&"]+)|[?&]start=([^&"]+)/g)].map((m) => decodeURIComponent(m[1] ?? m[2]!));
}

/** A page's HTML with the entities `html` escapes turned back into text. */
function text(page: { body: string }): string {
  return page.body.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

test("a booking page offers only free slots in its windows, after the notice and within the horizon", async () => {
  await start();
  const ana = await signedIn("ana");
  const main = await defaultCalendar(ana);
  const gymRes = await api(ana, "POST", "/calendars", { name: "Gym", color: "#00aa00" });
  const gym = (JSON.parse(gymRes.body) as { id: string }).id;
  // Tuesday 10:00–11:00 Prague is busy in the chosen calendar; Wednesday's
  // event is in a calendar not chosen, and Thursday's shows as free.
  await createEvent(ana, { start: "2026-06-16T08:00:00Z", end: "2026-06-16T09:00:00Z" });
  await createEvent(ana, { calendarId: gym, start: "2026-06-17T07:00:00Z", end: "2026-06-17T10:00:00Z" });
  await createEvent(ana, { start: "2026-06-18T07:00:00Z", end: "2026-06-18T10:00:00Z", showAs: "free" });
  const page = await createPage(ana, { calendarIds: [main] });

  expect(page.url).toMatch(/^https:\/\/calendar\.hub\.test\/book\/[A-Za-z0-9_-]{43}$/);
  const shown = await booker().get(page.url);

  expect(shown.status).toBe(200);
  expect(shown.url).toBe(page.url); // no detour through sign-in
  expect(text(shown)).toContain("An hour with Ana");
  expect(text(shown)).not.toContain("Busy thing");
  const starts = slotStarts(shown);
  // Monday: 11:00 now plus two hours' notice is past the window.
  expect(starts.filter((s) => s.startsWith("2026-06-15"))).toEqual([]);
  // Tuesday (Prague is UTC+2): 09:00 and 11:00 only.
  expect(starts.filter((s) => s.startsWith("2026-06-16"))).toEqual(["2026-06-16T07:00:00.000Z", "2026-06-16T09:00:00.000Z"]);
  // Wednesday and Thursday: every half hour.
  const allMorning = (date: string) => ["07:00", "07:30", "08:00", "08:30", "09:00"].map((t) => `${date}T${t}:00.000Z`);
  expect(starts.filter((s) => s.startsWith("2026-06-17"))).toEqual(allMorning("2026-06-17"));
  expect(starts.filter((s) => s.startsWith("2026-06-18"))).toEqual(allMorning("2026-06-18"));
  // Weekend: none. Next Monday: only slots starting before the horizon (09:00 UTC).
  expect(starts.filter((s) => s.startsWith("2026-06-20") || s.startsWith("2026-06-21"))).toEqual([]);
  expect(starts.filter((s) => s.startsWith("2026-06-22"))).toEqual(["2026-06-22T07:00:00.000Z", "2026-06-22T07:30:00.000Z", "2026-06-22T08:00:00.000Z", "2026-06-22T08:30:00.000Z"]);
});

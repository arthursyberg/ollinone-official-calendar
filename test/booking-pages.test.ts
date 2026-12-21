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

function slotLink(page: BookingPageJson, start: string, duration = 60): string {
  return `${page.url}/slot?duration=${duration}&start=${encodeURIComponent(start)}`;
}

/** Books `start` as a booker would: opens the slot's form, then sends it. */
async function book(page: BookingPageJson, start: string, fields: Record<string, string> = {}, who: Browser = booker()): Promise<Page> {
  const form = await who.get(slotLink(page, start));
  expect(form.status, form.body).toBe(200);
  return who.post(page.url, { start, duration: "60", name: "Zoe Booker", ...fields });
}

async function occurrences(person: Person) {
  const res = await api(person, "GET", "/occurrences?start=2026-06-15T00:00:00Z&end=2026-06-29T00:00:00Z&timeZone=Europe/Prague");
  return (JSON.parse(res.body) as { occurrences: { title: string; start: string; end: string; calendarId: string }[] }).occurrences;
}

async function bookingsOf(person: Person): Promise<BookingJson[]> {
  return (JSON.parse((await api(person, "GET", "/bookings")).body) as { bookings: BookingJson[] }).bookings;
}

test("a booker books a slot without signing in: it lands on the owner's calendar and is no longer offered", async () => {
  await start();
  const ana = await signedIn("ana");
  const page = await createPage(ana);

  const done = await book(page, "2026-06-16T07:00:00Z", { note: "About the garden" });

  expect(done.status).toBe(200);
  expect(done.url).toMatch(/^https:\/\/calendar\.hub\.test\/booking\/[A-Za-z0-9_-]{43}$/);
  expect(text(done)).toContain("Booked.");
  expect(text(done)).toContain("Tuesday, June 16, 2026, 09:00 – 10:00 (Europe/Prague)");
  // No email field without mail.
  expect((await booker().get(slotLink(page, "2026-06-16T09:00:00Z"))).body).not.toContain('name="email"');

  const [event] = (await occurrences(ana)).filter((o) => o.title.includes("Zoe Booker"));
  expect(event).toMatchObject({ title: "Zoe Booker (An hour with Ana)", start: "2026-06-16T07:00:00.000Z", end: "2026-06-16T08:00:00.000Z", calendarId: await defaultCalendar(ana) });
  expect(await bookingsOf(ana)).toEqual([
    expect.objectContaining({ pageTitle: "An hour with Ana", name: "Zoe Booker", note: "About the garden", status: "confirmed", email: null, start: "2026-06-16T07:00:00.000Z" }),
  ]);
  const starts = slotStarts(await booker().get(page.url));
  expect(starts).not.toContain("2026-06-16T07:00:00.000Z");
  expect(starts).not.toContain("2026-06-16T07:30:00.000Z");
  expect(starts).toContain("2026-06-16T08:00:00.000Z");

  // The same slot again: taken.
  const again = await booker().post(page.url, { start: "2026-06-16T07:00:00Z", duration: "60", name: "Yan" });
  expect(again.status).toBe(409);
  expect(text(again)).toContain("isn't available any more");
});

test("two bookers sending the same slot at once: one gets it", async () => {
  await start();
  const ana = await signedIn("ana");
  const page = await createPage(ana);

  const results = await Promise.all(
    ["Zoe", "Yan", "Xia"].map((name) => booker().post(page.url, { start: "2026-06-16T07:00:00Z", duration: "60", name })),
  );

  expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  expect(await bookingsOf(ana)).toHaveLength(1);
});

test("a booker can't book a time that isn't offered, nor without a name", async () => {
  await start();
  const ana = await signedIn("ana");
  const page = await createPage(ana);

  for (const start of ["2026-06-16T07:15:00Z", "2026-06-15T10:00:00Z", "2026-06-20T07:00:00Z", "2026-06-30T07:00:00Z", "nonsense"]) {
    const res = await booker().post(page.url, { start, duration: "60", name: "Zoe" });
    expect(res.status, start).toBeGreaterThanOrEqual(400);
  }
  expect((await booker().post(page.url, { start: "2026-06-16T07:00:00Z", duration: "45", name: "Zoe" })).status).toBe(400);
  const nameless = await booker().post(page.url, { start: "2026-06-16T07:00:00Z", duration: "60", name: "  " });
  expect(nameless.status).toBe(400);
  expect(text(nameless)).toContain("Please enter your name.");
  expect(await bookingsOf(ana)).toEqual([]);
});

test("a booker cancels through their link: the event goes and the slot is offered again", async () => {
  await start();
  const ana = await signedIn("ana");
  const page = await createPage(ana);
  const done = await book(page, "2026-06-16T07:00:00Z");

  const cancelled = await booker().post(`${done.url}/cancel`);

  expect(cancelled.status).toBe(200);
  expect(cancelled.url).toBe(done.url);
  expect(text(cancelled)).toContain("This booking is cancelled.");
  expect(cancelled.body).not.toContain("Cancel booking");
  expect((await occurrences(ana)).filter((o) => o.title.includes("Zoe"))).toEqual([]);
  expect(await bookingsOf(ana)).toEqual([]);
  expect(slotStarts(await booker().get(page.url))).toContain("2026-06-16T07:00:00.000Z");
});

test("a booking can't be cancelled by its booker once it has begun", async () => {
  await start();
  const ana = await signedIn("ana");
  const page = await createPage(ana);
  const done = await book(page, "2026-06-16T07:00:00Z");
  expect(done.body).toContain("Cancel booking");

  calendar.clock.set("2026-06-16T07:10:00Z");

  expect(done.body).toContain("Cancel booking");
  expect((await booker().get(done.url)).body).not.toContain("Cancel booking");
  expect(text(await booker().post(`${done.url}/cancel`))).toContain("Booked.");
});

test("the owner deleting a booking's event cancels the booking", async () => {
  await start();
  const ana = await signedIn("ana");
  const page = await createPage(ana);
  const done = await book(page, "2026-06-16T07:00:00Z");
  const [booking] = await bookingsOf(ana);

  expect((await api(ana, "DELETE", `/events/${booking!.eventId}`)).status).toBe(204);

  expect(text(await booker().get(done.url))).toContain("This booking is cancelled.");
  expect(await bookingsOf(ana)).toEqual([]);
});

test("approve-first: a booking waits, holds its slot, and becomes an event only once approved", async () => {
  await start();
  const ana = await signedIn("ana");
  const page = await createPage(ana, { requiresApproval: true });

  const first = await book(page, "2026-06-16T07:00:00Z");
  const second = await book(page, "2026-06-17T07:00:00Z", { name: "Yan" });

  expect(text(first)).toContain("Waiting for confirmation");
  expect((await occurrences(ana)).filter((o) => o.title.includes("(An hour with Ana)"))).toEqual([]);
  expect(slotStarts(await booker().get(page.url))).not.toContain("2026-06-16T07:00:00.000Z");
  const pending = await bookingsOf(ana);
  expect(pending.map((b) => [b.name, b.status])).toEqual([
    ["Zoe Booker", "pending"],
    ["Yan", "pending"],
  ]);

  const approved = await api(ana, "POST", `/bookings/${pending[0]!.id}/approve`, {});
  expect(approved.status).toBe(200);
  expect(JSON.parse(approved.body)).toMatchObject({ status: "confirmed", eventId: expect.any(String) });
  const declined = await api(ana, "POST", `/bookings/${pending[1]!.id}/decline`, {});
  expect(JSON.parse(declined.body)).toMatchObject({ status: "declined", eventId: null });
  expect((await api(ana, "POST", `/bookings/${pending[1]!.id}/approve`, {})).status).toBe(409);

  expect((await occurrences(ana)).filter((o) => o.title.includes("(An hour with Ana)")).map((o) => o.title)).toEqual(["Zoe Booker (An hour with Ana)"]);
  expect(text(await booker().get(first.url))).toContain("Booked.");
  expect(text(await booker().get(second.url))).toContain("This request was declined.");
  expect(slotStarts(await booker().get(page.url))).toContain("2026-06-17T07:00:00.000Z");
});

test("only the owner sees and decides their bookings", async () => {
  await start();
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const page = await createPage(ana, { requiresApproval: true });
  await book(page, "2026-06-16T07:00:00Z");
  const [booking] = await bookingsOf(ana);

  expect(await bookingsOf(ben)).toEqual([]);
  expect((await api(ben, "POST", `/bookings/${booking!.id}/approve`, {})).status).toBe(404);
  expect((await api(ben, "GET", `/booking-pages/${page.id}`)).status).toBe(404);
  expect((await api(ben, "PATCH", `/booking-pages/${page.id}`, { enabled: false })).status).toBe(404);
  expect((await api(ben, "DELETE", `/booking-pages/${page.id}`)).status).toBe(404);
  expect(JSON.parse((await api(ben, "GET", "/booking-pages")).body)).toEqual({ bookingPages: [] });
});

test("turning a page off, resetting its link and deleting it each stop bookings", async () => {
  await start();
  const ana = await signedIn("ana");
  const page = await createPage(ana);

  const off = await api(ana, "PATCH", `/booking-pages/${page.id}`, { enabled: false });
  expect(JSON.parse(off.body)).toMatchObject({ enabled: false });
  expect((await booker().get(page.url)).status).toBe(404);
  expect((await booker().post(page.url, { start: "2026-06-16T07:00:00Z", duration: "60", name: "Zoe" })).status).toBe(404);
  await api(ana, "PATCH", `/booking-pages/${page.id}`, { enabled: true });
  expect((await booker().get(page.url)).status).toBe(200);

  const reset = JSON.parse((await api(ana, "POST", `/booking-pages/${page.id}/reset-link`, {})).body) as BookingPageJson;
  expect(reset.url).not.toBe(page.url);
  expect((await booker().get(page.url)).status).toBe(404);
  expect((await booker().get(reset.url)).status).toBe(200);
  expect(JSON.parse((await api(ana, "GET", `/booking-pages/${page.id}`)).body).url).toBe(reset.url);

  expect((await api(ana, "DELETE", `/booking-pages/${page.id}`)).status).toBe(204);
  expect((await booker().get(reset.url)).status).toBe(404);
  expect(JSON.parse((await api(ana, "GET", "/booking-pages")).body)).toEqual({ bookingPages: [] });
});

test("buffers keep slots away from busy time on both sides", async () => {
  await start();
  const ana = await signedIn("ana");
  // Tuesday 10:30–11:00 Prague.
  await createEvent(ana, { start: "2026-06-16T08:30:00Z", end: "2026-06-16T09:00:00Z" });
  const page = await createPage(ana, { durations: [30], bufferBefore: 30, bufferAfter: 15 });

  const tuesday = slotStarts(await booker().get(`${page.url}?duration=30`)).filter((s) => s.startsWith("2026-06-16"));

  // 09:00 and 09:30 Prague end with 15 minutes to spare before 10:30; from
  // 10:00 on, a slot or its buffers touch the event, until 11:30 (30
  // minutes after it ends).
  expect(tuesday).toEqual(["2026-06-16T07:00:00.000Z", "2026-06-16T07:30:00.000Z", "2026-06-16T09:30:00.000Z"]);
});

test("a page offers each of its durations; a page can't be made with nonsense", async () => {
  await start();
  const ana = await signedIn("ana");
  const page = await createPage(ana, { durations: [30, 90] });
  const shown = await booker().get(page.url);
  expect(text(shown)).toContain("30 minutes");
  expect(text(shown)).toContain("1 h 30 min");
  const wednesday = (duration: number) =>
    booker()
      .get(`${page.url}?duration=${duration}&from=2026-06-17`)
      .then((p) => slotStarts(p).filter((s) => s.startsWith("2026-06-17")));
  expect(await wednesday(90)).toEqual(["2026-06-17T07:00:00.000Z", "2026-06-17T07:30:00.000Z", "2026-06-17T08:00:00.000Z", "2026-06-17T08:30:00.000Z"]);
  expect(await wednesday(30)).toHaveLength(6);

  const base = { title: "x", durations: [30], windows: WEEKDAYS_9_TO_12, horizonDays: 7 };
  for (const bad of [
    { ...base, title: "" },
    { ...base, durations: [] },
    { ...base, durations: [2] },
    { ...base, windows: [{ day: 7, start: "09:00", end: "10:00" }] },
    { ...base, windows: [{ day: 1, start: "10:00", end: "09:00" }] },
    { ...base, windows: [{ day: 1, start: "9:00", end: "10:00" }] },
    { ...base, horizonDays: 0 },
    { ...base, timeZone: "Mars/Olympus" },
    { ...base, minimumNotice: -5 },
    { ...base, calendarIds: ["00000000-0000-4000-8000-000000000000"] },
    { durations: [30], windows: WEEKDAYS_9_TO_12, horizonDays: 7 },
  ]) {
    const res = await api(ana, "POST", "/booking-pages", bad);
    expect(res.status, JSON.stringify(bad)).toBe(400);
  }
});

test("a booking page reveals nothing of the events behind it, and only calendars the owner may use count", async () => {
  await start();
  const ana = await signedIn("ana");
  const ben = await signedIn("ben");
  const bensRes = await api(ben, "POST", "/calendars", { name: "Ben's", color: "#123456" });
  const bens = (JSON.parse(bensRes.body) as { id: string }).id;
  await createEvent(ana, { title: "Secret dentist", visibility: "private", location: "Clinic", start: "2026-06-16T07:00:00Z", end: "2026-06-16T08:00:00Z" });
  // Wednesday morning is busy in Ben's calendar.
  await createEvent(ben, { calendarId: bens, start: "2026-06-17T07:00:00Z", end: "2026-06-17T10:00:00Z" });

  // Ben's calendar isn't shared with Ana: she can't use it, to check or to land in.
  expect((await api(ana, "POST", "/booking-pages", { title: "x", durations: [30], windows: WEEKDAYS_9_TO_12, horizonDays: 7, calendarIds: [bens] })).status).toBe(400);
  await api(ben, "POST", `/calendars/${bens}/shares`, { username: "ana", role: "freebusy" });
  expect((await api(ana, "POST", "/booking-pages", { title: "x", durations: [30], windows: WEEKDAYS_9_TO_12, horizonDays: 7, calendarId: bens })).status).toBe(400);
  const page = await createPage(ana, { calendarIds: [await defaultCalendar(ana), bens] });

  const shown = await booker().get(page.url);
  expect(text(shown)).not.toContain("Secret");
  expect(text(shown)).not.toContain("Clinic");
  expect(text(shown)).not.toContain("Busy thing");
  const starts = slotStarts(shown);
  expect(starts).not.toContain("2026-06-16T07:00:00.000Z");
  expect(starts.filter((s) => s.startsWith("2026-06-17"))).toEqual([]);

  // Once Ben stops sharing, his calendar no longer counts.
  await api(ben, "DELETE", `/calendars/${bens}/shares/${ana.sub}`);
  expect(slotStarts(await booker().get(page.url)).filter((s) => s.startsWith("2026-06-17"))).toHaveLength(5);
});

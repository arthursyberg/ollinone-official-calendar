import { afterEach, expect, test } from "vitest";
import { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startRecordingSmtpServer, type Mail, type RecordingSmtpServer } from "./harness/smtp.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Guests outside the Hub (#18): invited by email when the Admin has set
// up SMTP, answering through a token link with no sign-in, and emailed
// about changes.

let hub: StandInHub;
let calendar: RunningCalendar;
let smtp: RecordingSmtpServer;

async function start(options: { mail?: boolean; smtpAuth?: boolean } = {}) {
  hub = await startStandInHub();
  smtp = await startRecordingSmtpServer();
  const mail = options.mail ?? true;
  calendar = await startCalendar({
    hub,
    database: await createTestDatabase(),
    config: mail
      ? {
          smtp: {
            host: smtp.host,
            port: smtp.port,
            from: "Calendar <calendar@hub.test>",
            ...(options.smtpAuth ? { username: "mailer", password: "mail-secret" } : {}),
          },
        }
      : {},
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

interface EventJson {
  id: string;
  title: string;
  emailGuests: { id: string; email: string; response: string }[];
}

function api(person: Person, method: string, path: string, body?: unknown) {
  return person.browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

async function signedIn(username: string): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, username, browser };
}

async function createEvent(person: Person, fields: Record<string, unknown> = {}) {
  const res = await api(person, "POST", "/events", {
    title: "Planning",
    start: "2027-01-04T09:00:00Z",
    end: "2027-01-04T10:00:00Z",
    timeZone: "Europe/Prague",
    location: "Room 4",
    description: "Bring the numbers.",
    ...fields,
  });
  expect(res.status).toBe(201);
  return JSON.parse(res.body) as EventJson;
}

async function inviteEmail(person: Person, eventId: string, email: string) {
  const res = await api(person, "POST", `/events/${eventId}/guests`, { email });
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as { id: string; email: string; response: string };
}

async function event(person: Person, id: string) {
  const res = await api(person, "GET", `/events/${id}`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as EventJson;
}

/** Waits for the `n`th message to `address` (1-based). */
async function mailTo(address: string, n = 1): Promise<Mail> {
  await expect.poll(() => smtp.to(address).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(n);
  return smtp.to(address)[n - 1]!;
}

function rsvpLink(mail: Mail): string {
  const link = /https:\/\/calendar\.hub\.test\/rsvp\/[A-Za-z0-9_-]+/.exec(mail.text)?.[0];
  expect(link).toBeDefined();
  return link!;
}

/** A page's HTML with the entities `html` escapes turned back into text. */
function text(page: { body: string }): string {
  return page.body.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** A guest outside the Hub: a browser with no session at all. */
function outsider(): Browser {
  return calendar.browser();
}

test("an outside guest is emailed an invitation, opens its link without signing in and answers", async () => {
  await start();
  const ana = await signedIn("ana");
  const planning = await createEvent(ana);

  const guest = await inviteEmail(ana, planning.id, "Zoe@Example.org");

  expect(guest).toEqual({ id: expect.any(String), email: "zoe@example.org", response: "needsAction" });
  const mail = await mailTo("zoe@example.org");
  expect(mail.headers.get("from")).toContain("calendar@hub.test");
  expect(mail.subject).toBe("Invitation: Planning");
  expect(mail.text).toContain("ana invited you to Planning");
  expect(mail.text).toContain("Monday, January 4, 2027, 10:00 – 11:00 (Europe/Prague)");
  expect(mail.text).toContain("Room 4");
  expect(mail.text).toContain("Bring the numbers.");

  const zoe = outsider();
  const page = await zoe.get(rsvpLink(mail));
  expect(page.status).toBe(200);
  expect(page.url).toBe(rsvpLink(mail)); // no detour through sign-in
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("cache-control")).toBe("no-store");
  expect(page.body).toContain("Planning");
  expect(page.body).toContain("Room 4");
  expect(page.body).toContain("Organized by ana");

  const answered = await zoe.post(rsvpLink(mail), { response: "accepted" });
  expect(answered.status).toBe(200);
  expect(answered.url).toBe(rsvpLink(mail));
  expect(text(answered)).toContain("You're going");

  expect((await event(ana, planning.id)).emailGuests).toEqual([{ id: guest.id, email: "zoe@example.org", response: "accepted" }]);
});

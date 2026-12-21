import { afterEach, expect, test } from "vitest";
import { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { startRecordingSmtpServer, type Mail, type RecordingSmtpServer } from "./harness/smtp.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { api, eventCreator, ok, quiet, signedIn, type Person } from "./harness/people.ts";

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

interface EventJson {
  id: string;
  title: string;
  emailGuests: { id: string; email: string; response: string }[];
}

const createEvent = eventCreator<EventJson>({ title: "Planning", start: "2027-01-04T09:00:00Z", end: "2027-01-04T10:00:00Z", timeZone: "Europe/Prague", location: "Room 4", description: "Bring the numbers." });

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
  const ana = await signedIn(calendar, hub, "ana");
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

function bootOf(body: string) {
  return JSON.parse(/<script id="boot" type="application\/json">(.*?)<\/script>/.exec(body)![1]!) as { mail: boolean };
}

test("without SMTP, inviting by email is refused and the browser app is told mail is off", async () => {
  await start({ mail: false });
  const ana = await signedIn(calendar, hub, "ana");
  const planning = await createEvent(ana, { emailGuests: ["zoe@example.org"] });

  const res = await api(ana, "POST", `/events/${planning.id}/guests`, { email: "zoe@example.org" });

  expect(res.status).toBe(400);
  expect(JSON.parse(res.body)).toEqual({ error: "mail_not_set_up" });
  expect((await event(ana, planning.id)).emailGuests).toEqual([]);
  expect(bootOf((await ana.browser.get(`${calendar.config.appUrl}/`)).body).mail).toBe(false);
  expect(smtp.messages).toEqual([]);
});

test("with SMTP the browser app is told mail is on, and mail goes through the Admin's mail account", async () => {
  await start({ smtpAuth: true });
  const ana = await signedIn(calendar, hub, "ana");
  expect(bootOf((await ana.browser.get(`${calendar.config.appUrl}/`)).body).mail).toBe(true);

  await createEvent(ana, { emailGuests: ["zoe@example.org", { email: "Yan@Example.org" }] });

  expect((await mailTo("zoe@example.org")).auth).toEqual({ username: "mailer", password: "mail-secret" });
  expect((await mailTo("yan@example.org")).subject).toBe("Invitation: Planning");
});

test("malformed addresses are refused; inviting an address again sends nothing new", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const planning = await createEvent(ana);

  for (const email of ["", "zoe", "zoe@", "zoe@example", "a b@example.org", "zoe@example.org\r\nBcc: x@example.org", 42]) {
    const res = await api(ana, "POST", `/events/${planning.id}/guests`, { email });
    expect(res.status, String(email)).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_invitation" });
  }
  const first = await inviteEmail(ana, planning.id, "zoe@example.org");
  await mailTo("zoe@example.org");
  expect(await inviteEmail(ana, planning.id, "ZOE@example.org")).toEqual(first);

  await inviteEmail(ana, planning.id, "yan@example.org");
  await mailTo("yan@example.org");
  expect(smtp.to("zoe@example.org")).toHaveLength(1);
  expect((await event(ana, planning.id)).emailGuests.map((g) => g.email).sort()).toEqual(["yan@example.org", "zoe@example.org"]);
});

test("each guest's link carries at least 128 random bits and shows only their event", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const planning = await createEvent(ana, { emailGuests: ["zoe@example.org", "yan@example.org"] });
  await createEvent(ana, { title: "Secret retreat", location: "Island", emailGuests: ["xia@example.org"] });

  const links = [await mailTo("zoe@example.org"), await mailTo("yan@example.org"), await mailTo("xia@example.org")].map(rsvpLink);
  const tokens = links.map((l) => l.split("/rsvp/")[1]!);
  expect(new Set(tokens).size).toBe(3);
  for (const token of tokens) expect(Buffer.from(token, "base64url").length).toBeGreaterThanOrEqual(16);

  const zoes = text(await outsider().get(links[0]!));
  expect(zoes).toContain("Planning");
  expect(zoes).toContain("zoe@example.org");
  expect(zoes).not.toContain("Secret retreat");
  expect(zoes).not.toContain("yan@example.org"); // nor the other guests

  // A guessed or altered token finds nothing, and reveals nothing.
  const altered = `${tokens[0]!.slice(0, -1)}${tokens[0]!.endsWith("A") ? "B" : "A"}`;
  for (const bad of [altered, "x", planning.id]) {
    const page = await outsider().get(`${calendar.config.appUrl}/rsvp/${bad}`);
    expect(page.status).toBe(404);
    expect(page.body).not.toContain("Planning");
  }
  const forged = await outsider().post(`${calendar.config.appUrl}/rsvp/${altered}`, { response: "accepted" });
  expect(forged.status).toBe(404);
  expect((await event(ana, planning.id)).emailGuests.map((g) => g.response)).toEqual(["needsAction", "needsAction"]);
});

test("a guest can change their answer, and a bad answer changes nothing", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const planning = await createEvent(ana, { emailGuests: ["zoe@example.org"] });
  const link = rsvpLink(await mailTo("zoe@example.org"));
  const zoe = outsider();

  expect(text(await zoe.get(link))).toContain("You haven't answered yet.");
  expect(text(await zoe.post(link, { response: "tentative" }))).toContain("You might go.");
  expect((await zoe.post(link, { response: "needsAction" })).status).toBe(400);
  expect((await zoe.post(link, { response: "maybe" })).status).toBe(400);
  expect(text(await zoe.post(link, { response: "declined" }))).toContain("You're not going.");

  expect((await event(ana, planning.id)).emailGuests.map((g) => g.response)).toEqual(["declined"]);
});

test("outside guests are emailed when the event changes, with their link, but not for changes they can't see", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const planning = await createEvent(ana, { emailGuests: ["zoe@example.org"] });
  const link = rsvpLink(await mailTo("zoe@example.org"));

  // What guests may do, and whether it shows as busy, aren't for outsiders;
  // fields sent back unchanged change nothing.
  expect((await api(ana, "PATCH", `/events/${planning.id}`, { guestPermissions: { seeGuests: false }, showAs: "free" })).status).toBe(200);
  expect((await api(ana, "PATCH", `/events/${planning.id}`, { title: "Planning", start: "2027-01-04T09:00:00Z" })).status).toBe(200);
  expect((await api(ana, "PATCH", `/events/${planning.id}`, { start: "2027-01-05T13:00:00Z", end: "2027-01-05T14:30:00Z", title: "Budget" })).status).toBe(200);

  const updated = await mailTo("zoe@example.org", 2);
  expect(updated.subject).toBe("Updated: Budget");
  expect(updated.text).toContain("Tuesday, January 5, 2027, 14:00 – 15:30 (Europe/Prague)");
  expect(rsvpLink(updated)).toBe(link);
  expect(smtp.to("zoe@example.org")).toHaveLength(2);
  expect(text(await outsider().get(link))).toContain("Budget");
});

test("outside guests are emailed when the event is cancelled, and their link stops working", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const planning = await createEvent(ana, { emailGuests: ["zoe@example.org"] });
  const link = rsvpLink(await mailTo("zoe@example.org"));

  expect((await api(ana, "DELETE", `/events/${planning.id}`)).status).toBe(204);

  const cancelled = await mailTo("zoe@example.org", 2);
  expect(cancelled.subject).toBe("Cancelled: Planning");
  expect(cancelled.text).toContain("Planning has been cancelled.");
  expect(cancelled.text).not.toContain("/rsvp/");
  expect((await outsider().get(link)).status).toBe(404);
});

test("when the organizer is erased, outside guests of the events deleted with them are emailed the cancellation", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  await createEvent(ana, { emailGuests: ["zoe@example.org"] });
  // A calendar Ana shared with an editor passes on to Bo, events and all: nobody is told anything.
  const team = await ok(ana, "POST", "/calendars", { name: "Team" });
  await ok(ana, "POST", `/calendars/${team.id}/shares`, { username: "bo", role: "editor" });
  await createEvent(ana, { title: "Standup", calendarId: team.id, emailGuests: ["yan@example.org"] });
  await mailTo("zoe@example.org");
  await mailTo("yan@example.org");

  hub.deleteUser(ana.sub);
  expect((await hub.sendNotice(calendar, { type: "user.deleted", subject: ana.sub })).status).toBe(204);

  const cancelled = await mailTo("zoe@example.org", 2);
  expect(cancelled.subject).toBe("Cancelled: Planning");
  expect(cancelled.text).toContain("Planning has been cancelled.");
  await quiet();
  expect(smtp.to("yan@example.org")).toHaveLength(1);
  expect((await ok(bo, "GET", "/occurrences?start=2027-01-04T00:00:00Z&end=2027-01-05T00:00:00Z&timeZone=UTC")).occurrences).toMatchObject([{ title: "Standup" }]);
});

test("an outside guest the organizer removes is emailed, and their link stops working", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const ben = await signedIn(calendar, hub, "ben");
  const planning = await createEvent(ana, { guests: ["ben"] });
  const zoe = await inviteEmail(ana, planning.id, "zoe@example.org");
  const link = rsvpLink(await mailTo("zoe@example.org"));

  // A guest (even one who may invite) can't remove anyone.
  expect((await api(ben, "DELETE", `/events/${planning.id}/email-guests/${zoe.id}`)).status).toBe(403);
  expect((await api(ana, "DELETE", `/events/${planning.id}/email-guests/${zoe.id}`)).status).toBe(204);
  expect((await api(ana, "DELETE", `/events/${planning.id}/email-guests/${zoe.id}`)).status).toBe(404);

  const removed = await mailTo("zoe@example.org", 2);
  expect(removed.subject).toBe("Uninvited: Planning");
  expect(removed.text).toContain("ana removed you from the guests of Planning.");
  expect((await outsider().get(link)).status).toBe(404);
  expect((await event(ana, planning.id)).emailGuests).toEqual([]);
});

test("who may invite by email and see outside guests follows the guest permissions", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const ben = await signedIn(calendar, hub, "ben");
  const cy = await signedIn(calendar, hub, "cy");
  const planning = await createEvent(ana, { guests: ["ben"], guestPermissions: { invite: false } });

  expect((await api(ben, "POST", `/events/${planning.id}/guests`, { email: "zoe@example.org" })).status).toBe(403);
  expect((await api(cy, "POST", `/events/${planning.id}/guests`, { email: "zoe@example.org" })).status).toBe(404);
  await api(ana, "PATCH", `/events/${planning.id}`, { guestPermissions: { invite: true } });
  expect(await inviteEmail(ben, planning.id, "zoe@example.org")).toMatchObject({ email: "zoe@example.org" });
  await mailTo("zoe@example.org");

  expect((await event(ben, planning.id)).emailGuests.map((g) => g.email)).toEqual(["zoe@example.org"]);
  await api(ana, "PATCH", `/events/${planning.id}`, { guestPermissions: { seeGuests: false } });
  expect((await event(ben, planning.id)).emailGuests).toEqual([]);
  expect((await event(ana, planning.id)).emailGuests.map((g) => g.email)).toEqual(["zoe@example.org"]);
});

const TEN_MINUTES = 10 * 60 * 1000;

test("an RSVP link is rate limited per token: 30 requests in ten minutes", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  await createEvent(ana, { emailGuests: ["zoe@example.org"] });
  const link = rsvpLink(await mailTo("zoe@example.org"));

  // From many addresses, as a link shared around would be.
  for (let i = 0; i < 30; i++) {
    const res = i % 2 ? await outsider().get(link, { headers: { "cf-connecting-ip": `198.51.100.${i}` } }) : await outsider().post(link, { response: "accepted" }, { follow: false, headers: { "cf-connecting-ip": `198.51.100.${i}` } });
    expect(res.status, `request ${i + 1}`).toBeLessThan(400);
  }
  const limited = await outsider().get(link, { headers: { "cf-connecting-ip": "203.0.113.9" } });
  expect(limited.status).toBe(429);
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(limited.body).not.toContain("Planning");

  calendar.clock.advance(TEN_MINUTES);
  expect((await outsider().get(link, { headers: { "cf-connecting-ip": "203.0.113.9" } })).status).toBe(200);
});

test("RSVP links are rate limited per IP: 100 requests in ten minutes, guessing included", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  await createEvent(ana, { emailGuests: ["zoe@example.org"] });
  const link = rsvpLink(await mailTo("zoe@example.org"));
  const from = (ip: string) => ({ headers: { "cf-connecting-ip": ip } });

  for (let i = 0; i < 100; i++) {
    const res = await outsider().get(`${calendar.config.appUrl}/rsvp/guess${i}`, from("192.0.2.1"));
    expect(res.status, `request ${i + 1}`).toBe(404);
  }
  const limited = await outsider().get(link, from("192.0.2.1"));
  expect(limited.status).toBe(429);
  expect(limited.body).not.toContain("Planning");
  // Others aren't held up.
  expect((await outsider().get(link, from("192.0.2.2"))).status).toBe(200);
});

test("mail that fails to send is tried again later", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  smtp.failNext(1);
  await createEvent(ana, { emailGuests: ["zoe@example.org"] });
  await expect.poll(() => smtp.failing(), { timeout: 10_000 }).toBe(0);
  expect(smtp.to("zoe@example.org")).toEqual([]);

  calendar.clock.advance(60_000);

  expect((await mailTo("zoe@example.org")).subject).toBe("Invitation: Planning");
});

test("a repeating event's invitation lists its next occurrences; changing one occurrence emails the guests", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const weekly = await createEvent(ana, { rrule: "FREQ=WEEKLY;BYDAY=MO;COUNT=4", emailGuests: ["zoe@example.org"] });
  const invitation = await mailTo("zoe@example.org");
  expect(invitation.text).toContain("Repeats weekly on Monday, 4 times");
  expect(invitation.text).toContain("Monday, January 11, 2027, 10:00 – 11:00 (Europe/Prague)");

  const res = await api(ana, "DELETE", `/events/${weekly.id}?occurrence=2027-01-11T09:00:00.000Z&scope=this`);
  expect(res.status).toBe(204);

  const updated = await mailTo("zoe@example.org", 2);
  expect(updated.subject).toBe("Updated: Planning");
  expect(updated.text).toContain("Monday, January 18, 2027");
  expect(updated.text).not.toContain("January 11");
});

test("splitting a repeating event gives its outside guests a link to the new series, keeping their answer", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const weekly = await createEvent(ana, { rrule: "FREQ=WEEKLY;BYDAY=MO", emailGuests: ["zoe@example.org"] });
  const oldLink = rsvpLink(await mailTo("zoe@example.org"));
  await outsider().post(oldLink, { response: "accepted" });

  const res = await api(ana, "PATCH", `/events/${weekly.id}?occurrence=2027-01-18T09:00:00.000Z&scope=following`, { title: "Planning v2" });
  expect(res.status).toBe(200);
  const series = JSON.parse(res.body) as EventJson;

  await expect.poll(() => smtp.to("zoe@example.org").length, { timeout: 10_000 }).toBe(3);
  const mails = smtp.to("zoe@example.org").slice(1);
  const forNew = mails.find((m) => m.subject === "Updated: Planning v2")!;
  const forOld = mails.find((m) => m.subject === "Updated: Planning")!;
  expect(forOld.text).toContain("until");
  expect(rsvpLink(forOld)).toBe(oldLink);
  expect(rsvpLink(forNew)).not.toBe(oldLink);
  expect(text(await outsider().get(rsvpLink(forNew)))).toContain("You're going.");
  expect(series.emailGuests).toEqual([{ id: expect.any(String), email: "zoe@example.org", response: "accepted" }]);
});

test("the organizer's browsers hear when an outside guest answers", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  await createEvent(ana, { emailGuests: ["zoe@example.org"] });
  const link = rsvpLink(await mailTo("zoe@example.org"));
  const stream = await ana.browser.events(`${calendar.config.appUrl}/api/updates`);
  expect(await stream.nextOf("ready")).not.toBeNull();

  await outsider().post(link, { response: "declined" });

  expect(await stream.nextOf("change", 10_000)).not.toBeNull();
  stream.close();
});

test("out of office and focus time have no outside guests either; an auto-declined Hub guest emails nobody outside", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  const away = { title: "Vacation", kind: "outOfOffice", declineMessage: "Away.", allDay: true, start: "2027-01-04", end: "2027-01-06", timeZone: "UTC" };

  expect((await api(ana, "POST", "/events", { ...away, emailGuests: ["zoe@example.org"] })).status).toBe(400);
  const vacation = await createEvent(ana, away);
  expect((await api(ana, "POST", `/events/${vacation.id}/guests`, { email: "zoe@example.org" })).status).toBe(400);
  // A meeting with only an outside guest can't become out of office.
  const planning = await createEvent(ana);
  await inviteEmail(ana, planning.id, "yan@example.org");
  expect((await api(ana, "PATCH", `/events/${planning.id}`, { kind: "focusTime" })).status).toBe(400);

  // Bo invites Ana (away: declined at once) and Zoe, who hears only of her invitation.
  const review = await createEvent(bo, { title: "Review", guests: ["ana"], emailGuests: ["zoe@example.org"] });
  const guests = (await event(bo, review.id)) as EventJson & { guests: { sub: string; response: string }[] };
  expect(guests.guests.find((g) => g.sub === ana.sub)?.response).toBe("declined");
  await mailTo("zoe@example.org");
  await quiet();
  expect(smtp.to("zoe@example.org").map((m) => m.subject)).toEqual(["Invitation: Review"]);
});

test("the RSVP page gives the time the way the guest's browser language writes it", async () => {
  await start();
  const ana = await signedIn(calendar, hub, "ana");
  await createEvent(ana, { emailGuests: ["zoe@example.org"] });
  const link = rsvpLink(await mailTo("zoe@example.org"));
  const zoe = outsider();
  zoe.language = "fr-FR";

  expect(text(await zoe.get(link))).toContain("lundi 4 janvier 2027, 10:00 – 11:00 (Europe/Prague)");
  expect(text(await outsider().get(link))).toContain("Monday, January 4, 2027, 10:00 – 11:00 (Europe/Prague)");
});

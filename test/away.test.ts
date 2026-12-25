import { afterEach, beforeEach, expect, test } from "vitest";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { api, defaultCalendar, ok, signedIn, type Person } from "./harness/people.ts";

// Out of office and focus time: events of their own kind on a User's own
// calendar. Invitations during out of office are declined with the User's
// message; focus time can silence the User's pushes; both show as busy.

let hub: StandInHub;
let calendar: RunningCalendar;

beforeEach(async () => {
  hub = await startStandInHub(); // its clock starts at 2026-06-15T09:00:00Z
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
});

/** Ana away the week of 22 June, with a message. */
function outOfOffice(fields: Record<string, unknown> = {}) {
  return {
    title: "Vacation",
    kind: "outOfOffice",
    declineMessage: "On vacation until 29 June, ask Bo.",
    allDay: true,
    start: "2026-06-22",
    end: "2026-06-27",
    timeZone: "UTC",
    ...fields,
  };
}

function meeting(fields: Record<string, unknown> = {}) {
  return { title: "Planning", start: "2026-06-23T09:00:00Z", end: "2026-06-23T10:00:00Z", timeZone: "UTC", ...fields };
}

async function guestOf(person: Person, eventId: string, sub: string) {
  const event = await ok(person, "GET", `/events/${eventId}`);
  return (event.guests as { sub: string; response: string; message: string | null }[]).find((g) => g.sub === sub);
}

test("an out-of-office period is an event of its own kind, with its message, always busy", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const created = await ok(ana, "POST", "/events", outOfOffice({ showAs: "free" }));
  expect(created).toMatchObject({
    kind: "outOfOffice",
    declineMessage: "On vacation until 29 June, ask Bo.",
    showAs: "busy",
  });
  const { occurrences } = await ok(ana, "GET", "/occurrences?start=2026-06-22T00:00:00Z&end=2026-06-29T00:00:00Z&timeZone=UTC");
  expect(occurrences).toMatchObject([{ eventId: created.id, kind: "outOfOffice", showAs: "busy" }]);

  // Ordinary events stay ordinary.
  expect(await ok(ana, "POST", "/events", meeting())).toMatchObject({ kind: "event", declineMessage: "" });

  // It can't be marked free later either.
  const res = await api(ana, "PATCH", `/events/${created.id}`, { showAs: "free" });
  expect(res.status).toBe(400);
});

test("out of office and focus time show as busy to someone who sees only free/busy", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  await ok(ana, "POST", `/calendars/${await defaultCalendar(ana)}/shares`, { username: "bo", role: "freebusy" });
  await ok(ana, "POST", "/events", outOfOffice({ allDay: false, start: "2026-06-22T00:00:00Z", end: "2026-06-23T00:00:00Z" }));
  await ok(ana, "POST", "/events", {
    title: "Deep work",
    kind: "focusTime",
    start: "2026-06-23T13:00:00Z",
    end: "2026-06-23T15:00:00Z",
    timeZone: "UTC",
  });
  const { occurrences } = await ok(bo, "GET", "/occurrences?start=2026-06-22T00:00:00Z&end=2026-06-29T00:00:00Z&timeZone=UTC");
  expect(occurrences).toHaveLength(2);
  for (const o of occurrences) {
    // Busy blocks only: nothing says what the time is for.
    expect(o).toMatchObject({ busyOnly: true, title: "", showAs: "busy", kind: "event" });
    expect(o).not.toHaveProperty("declineMessage");
  }
});

test("out of office and focus time are only for the User's own calendars, and have no guests", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  const anas = await defaultCalendar(ana);
  await ok(ana, "POST", `/calendars/${anas}/shares`, { username: "bo", role: "editor" });

  expect((await api(bo, "POST", "/events", outOfOffice({ calendarId: anas }))).status).toBe(403);
  expect((await api(bo, "POST", "/events", meeting({ kind: "focusTime", calendarId: anas }))).status).toBe(403);
  expect((await api(ana, "POST", "/events", outOfOffice({ guests: ["bo"] }))).status).toBe(400);
  expect((await api(ana, "POST", "/events", meeting({ kind: "lunch" }))).status).toBe(400);

  const away = await ok(ana, "POST", "/events", outOfOffice());
  expect((await api(ana, "POST", `/events/${away.id}/guests`, { username: "bo" })).status).toBe(400);
  // Bo may still edit Ana's ordinary events, but not turn them into her out of office.
  const planning = await ok(ana, "POST", "/events", meeting());
  expect((await api(bo, "PATCH", `/events/${planning.id}`, { kind: "outOfOffice" })).status).toBe(403);
  // A meeting with guests can't become out of office.
  await ok(ana, "POST", `/events/${planning.id}/guests`, { username: "bo" });
  expect((await api(ana, "PATCH", `/events/${planning.id}`, { kind: "outOfOffice" })).status).toBe(400);
});

test("an invitation during the guest's out of office is declined at once, with their message", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  await ok(ana, "POST", "/events", outOfOffice());

  // Invited when the meeting is created...
  const planning = await ok(bo, "POST", "/events", meeting({ guests: ["ana"] }));
  expect(planning.guests).toMatchObject([{ sub: ana.sub, response: "declined", message: "On vacation until 29 June, ask Bo." }]);
  // ...or later.
  const review = await ok(bo, "POST", "/events", meeting({ title: "Review", start: "2026-06-26T16:00:00Z", end: "2026-06-26T17:00:00Z" }));
  const guest = await ok(bo, "POST", `/events/${review.id}/guests`, { username: "ana" });
  expect(guest).toMatchObject({ response: "declined", message: "On vacation until 29 June, ask Bo." });
  expect(await guestOf(bo, review.id, ana.sub)).toMatchObject({ response: "declined", message: "On vacation until 29 June, ask Bo." });
  // Ana sees it declined too.
  expect((await ok(ana, "GET", `/events/${review.id}`)).invitation).toEqual({ response: "declined", hidden: false });

  // Ana changing her mind clears the message.
  await ok(ana, "PATCH", `/events/${review.id}/invitation`, { response: "accepted" });
  expect(await guestOf(bo, review.id, ana.sub)).toMatchObject({ response: "accepted", message: null });
});

test("invitations outside the out of office, or overlapping it only at an edge, stay unanswered", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  // All-day out of office covers whole dates in Ana's zone.
  await ok(ana, "PATCH", "/me", { timeZone: "America/New_York" });
  await ok(ana, "POST", "/events", outOfOffice({ timeZone: "America/New_York" }));

  // 22 June 02:00Z is still 21 June in New York.
  const before = await ok(bo, "POST", "/events", meeting({ start: "2026-06-22T02:00:00Z", end: "2026-06-22T04:00:00Z", guests: ["ana"] }));
  expect(before.guests).toMatchObject([{ response: "needsAction", message: null }]);
  // Overlapping by an hour is enough.
  const across = await ok(bo, "POST", "/events", meeting({ start: "2026-06-22T03:00:00Z", end: "2026-06-22T05:00:00Z", guests: ["ana"] }));
  expect(across.guests).toMatchObject([{ response: "declined" }]);
  // Ending exactly as it begins is not.
  const edge = await ok(bo, "POST", "/events", meeting({ start: "2026-06-27T02:00:00Z", end: "2026-06-27T04:00:00Z", guests: ["ana"] }));
  expect(edge.guests).toMatchObject([{ response: "declined" }]);
  const after = await ok(bo, "POST", "/events", meeting({ start: "2026-06-27T04:00:00Z", end: "2026-06-27T05:00:00Z", guests: ["ana"] }));
  expect(after.guests).toMatchObject([{ response: "needsAction" }]);
});

test("unanswered invitations already there when out of office is made or extended are declined; answered ones stay", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  const planning = await ok(bo, "POST", "/events", meeting({ guests: ["ana"] }));
  const lunch = await ok(bo, "POST", "/events", meeting({ title: "Lunch", start: "2026-06-24T11:00:00Z", end: "2026-06-24T12:00:00Z", guests: ["ana"] }));
  const review = await ok(bo, "POST", "/events", meeting({ title: "Review", start: "2026-06-26T16:00:00Z", end: "2026-06-26T17:00:00Z", guests: ["ana"] }));
  await ok(ana, "PATCH", `/events/${lunch.id}/invitation`, { response: "accepted" });

  // Away 22–24 June.
  const away = await ok(ana, "POST", "/events", outOfOffice({ end: "2026-06-25" }));
  expect(await guestOf(bo, planning.id, ana.sub)).toMatchObject({ response: "declined", message: "On vacation until 29 June, ask Bo." });
  expect(await guestOf(bo, lunch.id, ana.sub)).toMatchObject({ response: "accepted", message: null });
  expect(await guestOf(bo, review.id, ana.sub)).toMatchObject({ response: "needsAction" });

  // Extended to the 26th (and a new message): Review is declined with it.
  await ok(ana, "PATCH", `/events/${away.id}`, { end: "2026-06-27", declineMessage: "Back on the 29th." });
  expect(await guestOf(bo, review.id, ana.sub)).toMatchObject({ response: "declined", message: "Back on the 29th." });
  expect(await guestOf(bo, lunch.id, ana.sub)).toMatchObject({ response: "accepted" });
});

test("an unanswered invitation moved into the guest's out of office is declined", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  await ok(ana, "POST", "/events", outOfOffice());
  const planning = await ok(bo, "POST", "/events", meeting({ start: "2026-06-30T09:00:00Z", end: "2026-06-30T10:00:00Z", guests: ["ana"] }));
  expect(planning.guests).toMatchObject([{ response: "needsAction" }]);

  await ok(bo, "PATCH", `/events/${planning.id}`, { start: "2026-06-23T09:00:00Z", end: "2026-06-23T10:00:00Z" });

  expect(await guestOf(bo, planning.id, ana.sub)).toMatchObject({ response: "declined", message: "On vacation until 29 June, ask Bo." });
});

test("a repeating invitation is declined only when every occurrence falls in out of office", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  await ok(ana, "POST", "/events", outOfOffice());

  const conference = await ok(bo, "POST", "/events", meeting({ title: "Conference", rrule: "FREQ=DAILY;COUNT=3", guests: ["ana"] }));
  expect(conference.guests).toMatchObject([{ response: "declined" }]);
  const weekly = await ok(bo, "POST", "/events", meeting({ title: "Weekly", rrule: "FREQ=WEEKLY", guests: ["ana"] }));
  expect(weekly.guests).toMatchObject([{ response: "needsAction" }]);
  const longer = await ok(bo, "POST", "/events", meeting({ title: "Longer", rrule: "FREQ=DAILY;COUNT=10", guests: ["ana"] }));
  expect(longer.guests).toMatchObject([{ response: "needsAction" }]);
});

test("a repeating out of office declines invitations during any of its occurrences", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  // Ana is away every Friday.
  await ok(ana, "POST", "/events", outOfOffice({ start: "2026-06-19", end: "2026-06-20", rrule: "FREQ=WEEKLY", declineMessage: "Fridays off" }));
  const friday = await ok(bo, "POST", "/events", meeting({ start: "2026-07-10T09:00:00Z", end: "2026-07-10T10:00:00Z", guests: ["ana"] }));
  expect(friday.guests).toMatchObject([{ response: "declined", message: "Fridays off" }]);
  const thursday = await ok(bo, "POST", "/events", meeting({ start: "2026-07-09T09:00:00Z", end: "2026-07-09T10:00:00Z", guests: ["ana"] }));
  expect(thursday.guests).toMatchObject([{ response: "needsAction" }]);
});

test("focus time doesn't decline invitations", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  await ok(ana, "POST", "/events", meeting({ title: "Deep work", kind: "focusTime" }));
  const planning = await ok(bo, "POST", "/events", meeting({ guests: ["ana"] }));
  expect(planning.guests).toMatchObject([{ response: "needsAction" }]);
});

test("Find a time counts out of office and focus time as busy, even one sent as free", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const bo = await signedIn(calendar, hub, "bo");
  await ok(ana, "POST", "/events", outOfOffice({ allDay: false, start: "2026-06-22T09:00:00Z", end: "2026-06-22T11:00:00Z", showAs: "free" }));
  await ok(ana, "POST", "/events", meeting({ title: "Deep work", kind: "focusTime", start: "2026-06-22T13:00:00Z", end: "2026-06-22T14:00:00Z" }));
  const query = new URLSearchParams({ users: "ana", start: "2026-06-22T00:00:00Z", end: "2026-06-23T00:00:00Z" });
  const answer = await ok(bo, "GET", `/free-busy?${query}`);
  const anas = (answer.people as { username: string; busy: { start: string; end: string }[] }[]).find((p) => p.username === "ana")!;
  expect(anas.busy).toEqual([
    { start: "2026-06-22T09:00:00.000Z", end: "2026-06-22T11:00:00.000Z" },
    { start: "2026-06-22T13:00:00.000Z", end: "2026-06-22T14:00:00.000Z" },
  ]);
});

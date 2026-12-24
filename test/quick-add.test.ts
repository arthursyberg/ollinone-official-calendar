import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { api, signedIn } from "./harness/people.ts";

// Quick add through the JSON API: plain-language text in, a draft event out
// (nothing saved), read on the User's zone and Calendar's clock.

let hub: StandInHub;
let calendar: RunningCalendar;

beforeEach(async () => {
  hub = await startStandInHub();
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
  // Monday 15 June 2026, 09:00 UTC (the stand-in Hub shares this clock).
  calendar.clock.set("2026-06-15T09:00:00Z");
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
});


type Draft = Record<string, unknown>;

async function quickAdd(browser: Browser, text: string): Promise<Draft> {
  const res = await api(browser, "POST", "/quick-add", { text });
  expect(res.status, res.body).toBe(200);
  return JSON.parse(res.body);
}

test("the spec's example becomes lunch on Friday at 1 pm at Luigi's, with Ana as a guest", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const { browser } = await signedIn(calendar, hub, "ben");

  const draft = await quickAdd(browser, "Lunch with Ana Fri 1pm at Luigi's");

  expect(draft).toEqual({
    title: "Lunch with Ana",
    allDay: false,
    start: "2026-06-19T13:00:00.000Z",
    end: "2026-06-19T14:00:00.000Z",
    timeZone: "UTC",
    endTimeZone: "UTC",
    location: "Luigi's",
    rrule: null,
    guests: [{ name: "Ana", sub: ana.sub, username: "ana" }],
  });
});

/** Checks each text's draft against the fields given (only those). */
async function expectDrafts(browser: Browser, cases: [string, Draft][]) {
  for (const [text, expected] of cases) {
    const draft = await quickAdd(browser, text);
    expect({ text, ...pick(draft, Object.keys(expected)) }).toEqual({ text, ...expected });
  }
}

function pick(draft: Draft, keys: string[]): Draft {
  return Object.fromEntries(keys.map((k) => [k, draft[k]]));
}

test("dates: words, weekdays, month names and numbers; a date alone is all day", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");

  await expectDrafts(browser, [
    ["Dentist today", { title: "Dentist", allDay: true, start: "2026-06-15", end: "2026-06-16" }],
    ["Dentist tomorrow", { title: "Dentist", allDay: true, start: "2026-06-16", end: "2026-06-17" }],
    ["Dentist Mon", { title: "Dentist", start: "2026-06-15" }],
    ["Dentist on Wednesday", { title: "Dentist", start: "2026-06-17" }],
    ["Dentist next monday", { title: "Dentist", start: "2026-06-22" }],
    ["Dentist next Wed", { title: "Dentist", start: "2026-06-17" }],
    ["Dentist Dec 24", { title: "Dentist", start: "2026-12-24", end: "2026-12-25" }],
    ["Dentist 24 December", { title: "Dentist", start: "2026-12-24" }],
    ["Dentist on the 3rd of July", { title: "Dentist", start: "2026-07-03" }],
    ["Dentist December 24th 2027", { title: "Dentist", start: "2027-12-24" }],
    // Passed this year: next year's.
    ["Dentist Jan 5", { title: "Dentist", start: "2027-01-05" }],
    ["Dentist 7/4", { title: "Dentist", start: "2026-07-04" }],
    ["Dentist 2026-09-01", { title: "Dentist", start: "2026-09-01" }],
    ["Dentist the 20th", { title: "Dentist", start: "2026-06-20" }],
    ["Dentist the 10th", { title: "Dentist", start: "2026-07-10" }],
    ["Dentist in 3 days", { title: "Dentist", start: "2026-06-18" }],
    ["Dentist in 2 weeks", { title: "Dentist", start: "2026-06-29" }],
    ["Holiday Dec 24-26", { title: "Holiday", allDay: true, start: "2026-12-24", end: "2026-12-27" }],
    ["Holiday Aug 3 to Aug 7", { title: "Holiday", allDay: true, start: "2026-08-03", end: "2026-08-08" }],
    ["Conference Sep 9 for 3 days", { title: "Conference", allDay: true, start: "2026-09-09", end: "2026-09-12" }],
    ["Offsite all day Thursday", { title: "Offsite", allDay: true, start: "2026-06-18", end: "2026-06-19" }],
  ]);
});

test("times: am/pm, 24-hour, words and ranges; an hour unless said otherwise", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");

  await expectDrafts(browser, [
    ["Call Fri 1pm", { title: "Call", allDay: false, start: "2026-06-19T13:00:00.000Z", end: "2026-06-19T14:00:00.000Z" }],
    ["Call Fri at 1:30 pm", { start: "2026-06-19T13:30:00.000Z", end: "2026-06-19T14:30:00.000Z" }],
    ["Call Fri 16:45", { start: "2026-06-19T16:45:00.000Z" }],
    ["Call Fri noon", { title: "Call", start: "2026-06-19T12:00:00.000Z" }],
    // A bare hour: 1-7 afternoon, 8-11 morning.
    ["Call Fri at 3", { title: "Call", start: "2026-06-19T15:00:00.000Z" }],
    ["Call Fri at 10", { start: "2026-06-19T10:00:00.000Z" }],
    ["Call Fri 1-2pm", { start: "2026-06-19T13:00:00.000Z", end: "2026-06-19T14:00:00.000Z" }],
    ["Call Fri 11-1pm", { start: "2026-06-19T11:00:00.000Z", end: "2026-06-19T13:00:00.000Z" }],
    ["Call Fri 10am to 11:30am", { title: "Call", start: "2026-06-19T10:00:00.000Z", end: "2026-06-19T11:30:00.000Z" }],
    ["Call Fri from 1 to 3", { title: "Call", start: "2026-06-19T13:00:00.000Z", end: "2026-06-19T15:00:00.000Z" }],
    ["Call Fri 2pm until 4pm", { title: "Call", start: "2026-06-19T14:00:00.000Z", end: "2026-06-19T16:00:00.000Z" }],
    ["Party Sat 10pm-1am", { title: "Party", start: "2026-06-20T22:00:00.000Z", end: "2026-06-21T01:00:00.000Z" }],
    ["Dinner tonight", { title: "Dinner", start: "2026-06-15T19:00:00.000Z" }],
    ["Dinner tonight at 8", { title: "Dinner", start: "2026-06-15T20:00:00.000Z" }],
    ["Run tomorrow morning", { title: "Run", start: "2026-06-16T09:00:00.000Z" }],
    // "night" before a date is part of the name; after one, or after "at", it's 19:00.
    ["Movie night Fri 8pm", { title: "Movie night", start: "2026-06-19T20:00:00.000Z" }],
    ["Party Sat night", { title: "Party", start: "2026-06-20T19:00:00.000Z" }],
    ["Walk the dog tomorrow at night", { title: "Walk the dog", start: "2026-06-16T19:00:00.000Z" }],
    // A time alone: today if still ahead (it is 09:00), else tomorrow.
    ["Standup 9:30am", { title: "Standup", start: "2026-06-15T09:30:00.000Z" }],
    ["Standup 8am", { title: "Standup", start: "2026-06-16T08:00:00.000Z" }],
    ["Call mom in 2 hours", { title: "Call mom", start: "2026-06-15T11:00:00.000Z", end: "2026-06-15T12:00:00.000Z" }],
    // Nothing said: the next full hour.
    ["Think", { title: "Think", allDay: false, start: "2026-06-15T10:00:00.000Z", end: "2026-06-15T11:00:00.000Z" }],
  ]);
});

test("durations: hours, minutes and compact forms", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");

  await expectDrafts(browser, [
    ["Workshop Fri 2pm for 2 hours", { title: "Workshop", end: "2026-06-19T16:00:00.000Z" }],
    ["Workshop Fri 2pm for 30 min", { end: "2026-06-19T14:30:00.000Z" }],
    ["Workshop Fri 2pm for 1h30", { end: "2026-06-19T15:30:00.000Z" }],
    ["Workshop Fri 2pm for 1.5 hours", { end: "2026-06-19T15:30:00.000Z" }],
    ["Workshop Fri 2pm for half an hour", { title: "Workshop", end: "2026-06-19T14:30:00.000Z" }],
    ["Workshop for 45m Fri 2pm", { title: "Workshop", start: "2026-06-19T14:00:00.000Z", end: "2026-06-19T14:45:00.000Z" }],
  ]);
});

test("locations and guests", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const ben = await signedIn(calendar, hub, "ben");
  const { browser } = await signedIn(calendar, hub, "cy");

  await expectDrafts(browser, [
    ["Coffee at Blue Bottle tomorrow 9am", { title: "Coffee", location: "Blue Bottle", start: "2026-06-16T09:00:00.000Z" }],
    ["Coffee tomorrow 9am @ Blue Bottle", { title: "Coffee", location: "Blue Bottle" }],
    ["Meetup in Berlin on Friday", { title: "Meetup", location: "Berlin", start: "2026-06-19" }],
    ["Meetup in the park", { title: "Meetup in the park", location: "" }],
    [
      "Planning with Ana and Ben Fri 3pm",
      {
        title: "Planning with Ana and Ben",
        start: "2026-06-19T15:00:00.000Z",
        guests: [
          { name: "Ana", sub: ana.sub, username: "ana" },
          { name: "Ben", sub: ben.sub, username: "ben" },
        ],
      },
    ],
    // Handles join the guests but leave the title; unknown names stay unresolved.
    [
      "Sync @ben with Dora tomorrow",
      {
        title: "Sync with Dora",
        guests: [
          { name: "ben", sub: ben.sub, username: "ben" },
          { name: "Dora", sub: null, username: null },
        ],
      },
    ],
    ["Lunch with the team Fri", { title: "Lunch with the team", guests: [] }],
  ]);
});

test("repeats become RRULEs; a weekday rule starts on its first day", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");

  await expectDrafts(browser, [
    ["Standup every weekday 9:30am", { title: "Standup", rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", start: "2026-06-15T09:30:00.000Z" }],
    ["Gym every Tue and Thu 7am", { title: "Gym", rrule: "FREQ=WEEKLY;BYDAY=TU,TH", start: "2026-06-16T07:00:00.000Z" }],
    ["Review every other Friday 4pm", { title: "Review", rrule: "FREQ=WEEKLY;INTERVAL=2", start: "2026-06-19T16:00:00.000Z" }],
    ["Yoga on Mondays at 6pm", { title: "Yoga", rrule: "FREQ=WEEKLY", start: "2026-06-15T18:00:00.000Z" }],
    ["Water plants daily 8am", { title: "Water plants", rrule: "FREQ=DAILY" }],
    ["Rent monthly on the 1st", { title: "Rent", allDay: true, rrule: "FREQ=MONTHLY", start: "2026-07-01" }],
    ["Birthday Mar 3 every year", { title: "Birthday", allDay: true, rrule: "FREQ=YEARLY", start: "2027-03-03" }],
    ["Sprint every 2 weeks Mon 10am until Dec 31", { title: "Sprint", rrule: "FREQ=WEEKLY;INTERVAL=2;UNTIL=20261231" }],
    ["Lesson every Wed 5pm 10 times", { title: "Lesson", rrule: "FREQ=WEEKLY;COUNT=10", start: "2026-06-17T17:00:00.000Z" }],
  ]);
});

test("times are read on the User's own zone, across a daylight-saving change", async () => {
  const { browser } = await signedIn(calendar, hub, "ana", { timeZone: "America/New_York" });

  await expectDrafts(browser, [
    // 09:00 UTC is 05:00 in New York (EDT, -4).
    ["Call Fri 1pm", { start: "2026-06-19T17:00:00.000Z", timeZone: "America/New_York", endTimeZone: "America/New_York" }],
    // EST (-5) after November 1.
    ["Call Nov 2 1pm", { start: "2026-11-02T18:00:00.000Z" }],
    ["Breakfast 7am", { start: "2026-06-15T11:00:00.000Z" }],
  ]);
});

test("the draft saves as it is, and nothing is saved before", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");

  const { guests: _guests, ...draft } = await quickAdd(browser, "Standup every weekday 9:30am at Room 4");
  const range = "/occurrences?start=2026-06-15T00:00:00Z&end=2026-06-20T00:00:00Z&timeZone=UTC";
  expect(JSON.parse((await api(browser, "GET", range)).body).occurrences).toEqual([]);

  const saved = await api(browser, "POST", "/events", draft);
  expect(saved.status, saved.body).toBe(201);
  const after = JSON.parse((await api(browser, "GET", range)).body).occurrences as Draft[];
  expect(after.map((o) => [o.title, o.location, o.start])).toEqual([
    ["Standup", "Room 4", "2026-06-15T09:30:00.000Z"],
    ["Standup", "Room 4", "2026-06-16T09:30:00.000Z"],
    ["Standup", "Room 4", "2026-06-17T09:30:00.000Z"],
    ["Standup", "Room 4", "2026-06-18T09:30:00.000Z"],
    ["Standup", "Room 4", "2026-06-19T09:30:00.000Z"],
  ]);
});

test("empty or overlong text is refused", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");

  for (const body of [{ text: "" }, { text: "   " }, { text: "x".repeat(501) }, { text: 3 }, {}]) {
    const res = await api(browser, "POST", "/quick-add", body);
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_text" });
  }
});

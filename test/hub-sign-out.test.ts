import { afterEach, beforeEach, expect, test } from "vitest";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Calendar has no sign-out of its own: a User is signed out of Calendar
// when they sign out of their Hub, which ends Calendar's tokens there.

const PAST_ACCESS_TOKEN = 16 * 60 * 1000;

let hub: StandInHub;
let calendar: RunningCalendar;

beforeEach(async () => {
  hub = await startStandInHub();
  calendar = await startCalendar({ hub, database: await createTestDatabase() });
  await calendar.ready;
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
});

test("Calendar offers no sign-out of its own", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");

  const res = await browser.post(`${calendar.config.appUrl}/auth/sign-out`, {}, { follow: false });

  expect(res.status).toBe(404);
  expect((await browser.get(`${calendar.config.appUrl}/api/me`)).status).toBe(200);
});

test("signing out of the Hub signs the User out of Calendar in every browser", async () => {
  const sub = hub.addUser("ana");
  const laptop = calendar.browser();
  const desktop = calendar.browser();
  await signIn(calendar, hub, laptop, "ana");
  await signIn(calendar, hub, desktop, "ana");

  hub.signOut(sub);
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  for (const browser of [laptop, desktop]) {
    const me = await browser.get(`${calendar.config.appUrl}/api/me`);
    expect(me.status).toBe(401);
    expect(JSON.parse(me.body)).toEqual({ error: "sign_in_required" });
  }
});

test("signing out of the Hub leaves other Users signed in", async () => {
  const anaSub = hub.addUser("ana");
  hub.addUser("ben");
  const ana = calendar.browser();
  const ben = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
  await signIn(calendar, hub, ben, "ben");

  hub.signOut(anaSub);
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  expect((await ana.get(`${calendar.config.appUrl}/api/me`)).status).toBe(401);
  expect((await ben.get(`${calendar.config.appUrl}/api/me`)).status).toBe(200);
});

test("after signing out of the Hub, opening Calendar asks the Hub to sign in again, and that works", async () => {
  const sub = hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  hub.signOut(sub);
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  const page = await browser.get(`${calendar.config.appUrl}/`);
  expect(page.url.startsWith(`${hub.publicOrigin}/app-sign-in`)).toBe(true);

  await browser.post(page.url, { username: "ana" });
  expect((await browser.get(`${calendar.config.appUrl}/api/me`)).status).toBe(200);
});

test("a session the Hub ended sends the User to sign in", async () => {
  const sub = hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  hub.restrict(sub);
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  const page = await browser.get(`${calendar.config.appUrl}/`);

  // The Hub refuses a Restricted User at its sign-in page.
  expect(page.status).toBe(403);
  expect(page.url.startsWith(`${hub.publicOrigin}/app-sign-in`)).toBe(true);
});

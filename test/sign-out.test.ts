import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { createEvent, ok, pushesTo, quiet, signedInWithDevice } from "./harness/people.ts";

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

function signOut(browser: Browser) {
  return browser.post(`${calendar.config.appUrl}/auth/sign-out`);
}

test("Sign out goes through the Hub's end-session and lands on the signed-out page", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  const signInsBefore = hub.authorizeRequests.length;

  const page = await signOut(browser);

  const endSession = hub.endSessionRequests.at(-1)!;
  expect(endSession.get("post_logout_redirect_uri")).toBe(`${calendar.config.appUrl}/`);
  expect(endSession.get("id_token_hint")).toBeTruthy();
  expect(page.status).toBe(200);
  expect(page.url).toBe(`${calendar.config.appUrl}/`);
  expect(page.body).toContain("signed out of Calendar");
  expect(page.body).toContain("still signed in to your Hub");
  expect(page.body).toContain('href="/auth/sign-in');
  // It never sends the browser back into sign-in on its own.
  expect(hub.authorizeRequests.length).toBe(signInsBefore);
});

test("the signed-out page stays put when reloaded", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  await signOut(browser);

  const page = await browser.get(`${calendar.config.appUrl}/`);

  expect(page.url).toBe(`${calendar.config.appUrl}/`);
  expect(page.body).toContain("signed out of Calendar");
});

test("Sign in again from the signed-out page signs the User back in", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  await signOut(browser);

  const page = await browser.get(`${calendar.config.appUrl}/auth/sign-in?return_to=%2F`);

  expect(page.url).toBe(`${calendar.config.appUrl}/`);
  expect(page.body).toContain("ana");
  expect((await browser.get(`${calendar.config.appUrl}/api/me`)).status).toBe(200);
});

test("Sign out ends the session at once in that browser", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  const cookie = browser.cookie(calendar.config.appUrl, "calendar_session")!;

  await signOut(browser);

  // Even a copy of the old cookie no longer works.
  const replay = await fetch(`${calendar.url}/api/me`, { headers: { cookie: `calendar_session=${cookie}` } });
  expect(replay.status).toBe(401);
});

test("Sign out ends Calendar at once in every browser the User has", async () => {
  hub.addUser("ana");
  const laptop = calendar.browser();
  const desktop = calendar.browser();
  await signIn(calendar, hub, laptop, "ana");
  await signIn(calendar, hub, desktop, "ana");

  await signOut(laptop);

  // No waiting for the desktop's access token to run out: "sign in
  // required" at its next request (which also wipes its offline copy).
  const me = await desktop.json("GET", `${calendar.config.appUrl}/api/me`);
  expect(me.status).toBe(401);
  expect(JSON.parse(me.body)).toEqual({ error: "sign_in_required" });
});

test("after Sign out no reminder is pushed to the User's devices, whichever browser signed out", async () => {
  const ana = await signedInWithDevice(calendar, hub, "ana");
  const desktop = calendar.browser();
  await signIn(calendar, hub, desktop, "ana");
  const event = await createEvent(ana, { title: "Dentist", start: "2026-06-15T10:00:00Z", end: "2026-06-15T10:30:00Z" });
  await ok(ana, "PUT", `/events/${event.id}/reminders`, { reminders: [10] });

  await signOut(desktop);
  calendar.clock.set("2026-06-15T09:50:00Z");

  await quiet();
  expect(pushesTo(calendar, ana)).toEqual([]);
});

test("Sign out while the Hub can't be reached still ends every session, and shows the signed-out page", async () => {
  hub.addUser("ana");
  const laptop = calendar.browser();
  const desktop = calendar.browser();
  await signIn(calendar, hub, laptop, "ana");
  await signIn(calendar, hub, desktop, "ana");
  const cookies = [laptop, desktop].map((b) => b.cookie(calendar.config.appUrl, "calendar_session")!);
  // Calendar restarts while the Hub is down: it can't look up the Hub's end-session address.
  const database = calendar.config.databaseUrl;
  await calendar.stop();
  hub.discoveryDown = true;
  calendar = await startCalendar({ hub, database });
  await calendar.ready;
  const signInsBefore = hub.authorizeRequests.length;

  const res = await fetch(`${calendar.url}/auth/sign-out`, { method: "POST", headers: { cookie: `calendar_session=${cookies[0]}` }, redirect: "manual" });

  expect(res.status).toBe(200);
  const page = await res.text();
  expect(page).toContain("signed out of Calendar");
  expect(page).toContain("reach your Hub just now");
  expect(page).toContain('href="/auth/sign-in');
  expect(res.headers.getSetCookie().some((c) => c.startsWith("calendar_session=;"))).toBe(true);
  expect(hub.endSessionRequests).toEqual([]);
  expect(hub.authorizeRequests.length).toBe(signInsBefore);
  // Both sessions ended, though the Hub wasn't told.
  hub.discoveryDown = false;
  for (const cookie of cookies) {
    const me = await fetch(`${calendar.url}/api/me`, { headers: { cookie: `calendar_session=${cookie}` } });
    expect(me.status).toBe(401);
  }
});

test("Sign out leaves other Users signed in", async () => {
  hub.addUser("ana");
  hub.addUser("ben");
  const ana = calendar.browser();
  const ben = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
  await signIn(calendar, hub, ben, "ben");

  await signOut(ana);
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  expect((await ben.get(`${calendar.config.appUrl}/api/me`)).status).toBe(200);
});

test("a session the Hub ended sends the User to sign in, not to the signed-out page", async () => {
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

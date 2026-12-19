import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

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

test("Sign out ends Calendar in every browser at their next renewal", async () => {
  hub.addUser("ana");
  const laptop = calendar.browser();
  const desktop = calendar.browser();
  await signIn(calendar, hub, laptop, "ana");
  await signIn(calendar, hub, desktop, "ana");

  await signOut(laptop);
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  expect((await desktop.get(`${calendar.config.appUrl}/api/me`)).status).toBe(401);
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

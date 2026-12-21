import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";
import { signedIn } from "./harness/people.ts";

const MINUTE = 60 * 1000;
// The Hub's access tokens last 15 minutes.
const PAST_ACCESS_TOKEN = 16 * MINUTE;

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


function me(browser: Browser) {
  return browser.get(`${calendar.config.appUrl}/api/me`);
}

function refreshes() {
  return hub.tokenRequests.filter((r) => r.grant_type === "refresh_token").length;
}

test("a session keeps working for days as access tokens run out", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");

  for (let day = 0; day < 3; day++) {
    calendar.clock.advance(24 * 60 * MINUTE);
    expect((await me(browser)).status).toBe(200);
  }

  expect(refreshes()).toBe(3);
});

test("a session is not renewed while its access token is still good", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");

  calendar.clock.advance(14 * MINUTE);
  expect((await me(browser)).status).toBe(200);

  expect(refreshes()).toBe(0);
});

test("a Restricted User is shut out at the next renewal", async () => {
  const { sub, browser } = await signedIn(calendar, hub, "ana");
  hub.restrict(sub);
  expect((await me(browser)).status).toBe(200);

  calendar.clock.advance(PAST_ACCESS_TOKEN);
  const res = await me(browser);

  expect(res.status).toBe(401);
  expect(JSON.parse(res.body)).toEqual({ error: "sign_in_required" });
});

test("a session ended by the Hub stays ended even after the Restriction is lifted", async () => {
  const { sub, browser } = await signedIn(calendar, hub, "ana");
  hub.restrict(sub);
  calendar.clock.advance(PAST_ACCESS_TOKEN);
  await me(browser);

  hub.unrestrict(sub);

  expect((await me(browser)).status).toBe(401);
});

test("a deleted User is shut out at the next renewal", async () => {
  const { sub, browser } = await signedIn(calendar, hub, "ana");
  hub.deleteUser(sub);

  calendar.clock.advance(PAST_ACCESS_TOKEN);

  expect((await me(browser)).status).toBe(401);
});

test("a Hub error during renewal keeps the session for the next try", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");
  hub.failRefresh("server_error");
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  expect((await me(browser)).status).toBe(503);

  hub.failRefresh(null);
  expect((await me(browser)).status).toBe(200);
});

test("a Hub that doesn't answer during renewal keeps the session for the next try", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");
  hub.failRefresh("no_answer");
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  expect((await me(browser)).status).toBe(503);

  hub.failRefresh(null);
  expect((await me(browser)).status).toBe(200);
});

test("requests arriving together renew a session only once", async () => {
  const { browser } = await signedIn(calendar, hub, "ana");
  hub.refreshDelayMs = 100;
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  const answers = await Promise.all(Array.from({ length: 5 }, () => me(browser)));

  expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200]);
  expect(refreshes()).toBe(1);
  // The session kept the newest refresh token, so it renews again later.
  calendar.clock.advance(PAST_ACCESS_TOKEN);
  expect((await me(browser)).status).toBe(200);
});

test("User Deletion erases the User's sessions at once", async () => {
  const { sub, browser } = await signedIn(calendar, hub, "ana");
  const other = calendar.browser();
  await signIn(calendar, hub, other, "ana");

  const notice = await hub.sendNotice(calendar, { type: "user.deleted", subject: sub });

  expect(notice.status).toBe(204);
  expect((await me(browser)).status).toBe(401);
  expect((await me(other)).status).toBe(401);
});

test("User Deletion leaves other Users signed in", async () => {
  const ana = await signedIn(calendar, hub, "ana");
  const ben = await signedIn(calendar, hub, "ben");

  await hub.sendNotice(calendar, { type: "user.deleted", subject: ana.sub });

  expect((await me(ben.browser)).status).toBe(200);
});

test("a repeated User Deletion Notice, or one for a User Calendar never saw, is confirmed", async () => {
  const { sub } = await signedIn(calendar, hub, "ana");

  const first = await hub.sendNotice(calendar, { type: "user.deleted", subject: sub });
  const again = await hub.sendNotice(calendar, { type: "user.deleted", subject: sub });
  const unknown = await hub.sendNotice(calendar, { type: "user.deleted", subject: "999" });

  expect([first.status, again.status, unknown.status]).toEqual([204, 204, 204]);
});

// Seam 2 (test/seam2) builds a test image that treats access tokens as
// running out after a few seconds, so Restriction shows within a test.
test("a test build with a short access-token lifetime renews after it, not after the Hub's", async () => {
  await calendar.stop();
  calendar = await startCalendar({
    hub,
    database: await createTestDatabase(),
    config: { testAccessTokenSeconds: 3 },
  });
  await calendar.ready;
  const { sub, browser } = await signedIn(calendar, hub, "ana");

  calendar.clock.advance(2 * 1000);
  expect((await me(browser)).status).toBe(200);
  expect(refreshes()).toBe(0);

  calendar.clock.advance(2 * 1000);
  expect((await me(browser)).status).toBe(200);
  expect(refreshes()).toBe(1);

  hub.restrict(sub);
  calendar.clock.advance(4 * 1000);
  expect((await me(browser)).status).toBe(401);
});

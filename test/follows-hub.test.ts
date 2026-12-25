import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Calendar has no sign-out of its own: it follows whoever is signed in to
// the Hub in the browser. The Hub doesn't tell Apps when someone signs out
// or another User signs in there, so every page load asks it again.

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

function bootUser(body: string) {
  const boot = body.match(/<script id="boot" type="application\/json">(.*?)<\/script>/)?.[1];
  return boot ? JSON.parse(boot).user.username : null;
}

async function me(browser: Browser) {
  const res = await browser.get(`${calendar.config.appUrl}/api/me`);
  return res.status === 200 ? JSON.parse(res.body).username : res.status;
}

test("Calendar offers no sign-out of its own", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");

  const res = await browser.post(`${calendar.config.appUrl}/auth/sign-out`, {}, { follow: false });

  expect(res.status).toBe(404);
  expect(await me(browser)).toBe("ana");
});

test("opening Calendar while signed in to the Hub goes straight through, without the Hub's form", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  const asked = hub.authorizeRequests.length;

  const page = await browser.get(`${calendar.config.appUrl}/?view=month&date=2026-06-15`);

  expect(page.status).toBe(200);
  expect(page.url).toBe(`${calendar.config.appUrl}/?view=month&date=2026-06-15`);
  expect(bootUser(page.body)).toBe("ana");
  expect(hub.authorizeRequests.length).toBe(asked + 1);
  expect(await me(browser)).toBe("ana");
});

test("after another User signs in at the Hub, opening Calendar opens it as them", async () => {
  hub.addUser("ana");
  hub.addUser("ben");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");

  await browser.post(`${hub.publicOrigin}/sign-in`, { username: "ben" });
  // Until Calendar is opened again, it can't know.
  expect(await me(browser)).toBe("ana");

  const page = await browser.get(`${calendar.config.appUrl}/`);

  expect(bootUser(page.body)).toBe("ben");
  expect(await me(browser)).toBe("ben");
});

test("after signing out of the Hub, opening Calendar asks the Hub to sign in, and whoever signs in gets Calendar", async () => {
  const sub = hub.addUser("ana");
  hub.addUser("ben");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");

  hub.signOut(sub);
  expect((await browser.get(`${calendar.config.appUrl}/`)).url.startsWith(`${hub.publicOrigin}/app-sign-in`)).toBe(true);
  // Every page load does, for as long as nobody is signed in to the Hub.
  const page = await browser.get(`${calendar.config.appUrl}/`);
  expect(page.url.startsWith(`${hub.publicOrigin}/app-sign-in`)).toBe(true);

  const back = await browser.post(page.url, { username: "ben" });

  expect(bootUser(back.body)).toBe("ben");
  expect(await me(browser)).toBe("ben");
});

test("a page load keeps the same User's session, so their other tabs carry on", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  const session = browser.cookie(calendar.config.appUrl, "calendar_session");

  await browser.get(`${calendar.config.appUrl}/`);

  expect(browser.cookie(calendar.config.appUrl, "calendar_session")).toBe(session);
});

test("a page load gives the refresh token it no longer needs back to the Hub", async () => {
  const sub = hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  expect(hub.refreshTokensFor(sub)).toBe(1);

  await browser.get(`${calendar.config.appUrl}/`);
  await browser.get(`${calendar.config.appUrl}/`);

  await expect.poll(() => hub.refreshTokensFor(sub)).toBe(1);
});

test("signing out of the Hub leaves other Users' browsers signed in", async () => {
  const anaSub = hub.addUser("ana");
  hub.addUser("ben");
  const ana = calendar.browser();
  const ben = calendar.browser();
  await signIn(calendar, hub, ana, "ana");
  await signIn(calendar, hub, ben, "ben");

  hub.signOut(anaSub);

  const page = await ben.get(`${calendar.config.appUrl}/`);
  expect(bootUser(page.body)).toBe("ben");
});

test("with the Hub unreachable, a signed-in browser still opens Calendar", async () => {
  const database = await createTestDatabase();
  const first = await startCalendar({ hub, database });
  await first.ready;
  hub.addUser("ana");
  const browser = first.browser();
  await signIn(first, hub, browser, "ana");
  const session = browser.cookie(first.config.appUrl, "calendar_session")!;
  await first.stop();
  // A Calendar that has yet to find the Hub (it looks it up at first use).
  hub.discoveryDown = true;
  const second = await startCalendar({ hub, database });
  await second.ready;
  try {
    const signingIn = await fetch(`${second.url}/`, { headers: { cookie: `calendar_session=${session}` }, redirect: "manual" });
    expect(signingIn.headers.get("location")).toMatch(/^\/auth\/sign-in/);
    const back = await fetch(`${second.url}${signingIn.headers.get("location")}`, { headers: { cookie: `calendar_session=${session}` }, redirect: "manual" });
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/");
    const checked = back.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

    const page = await fetch(`${second.url}/`, { headers: { cookie: `calendar_session=${session}; ${checked}` }, redirect: "manual" });

    expect(page.status).toBe(200);
    expect(bootUser(await page.text())).toBe("ana");
  } finally {
    await second.stop();
  }
});

test("a Restricted User opening Calendar is refused by the Hub and signed out of Calendar", async () => {
  const sub = hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");
  hub.restrict(sub);
  calendar.clock.advance(PAST_ACCESS_TOKEN);

  const page = await browser.get(`${calendar.config.appUrl}/`);

  // The Hub refuses a Restricted User at its sign-in page.
  expect(page.status).toBe(403);
  expect(page.url.startsWith(`${hub.publicOrigin}/app-sign-in`)).toBe(true);
  expect(await me(browser)).toBe(401);
});

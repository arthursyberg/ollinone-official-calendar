import { afterEach, beforeEach, expect, test } from "vitest";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { startDatabaseProxy } from "./harness/database-proxy.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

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

test("a User opening Calendar signs in through the Hub and sees their username", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();

  const page = await signIn(calendar, hub, browser, "ana");

  expect(page.status).toBe(200);
  expect(page.url).toBe(`${calendar.config.appUrl}/`);
  expect(page.body).toContain("ana");
});

test("sign-in uses the code flow with PKCE S256, offline access and the client secret", async () => {
  hub.addUser("ana");

  await signIn(calendar, hub, calendar.browser(), "ana");

  const authorize = hub.authorizeRequests.at(-1)!;
  expect(authorize.get("response_type")).toBe("code");
  expect(authorize.get("response_mode")).toBe("query");
  expect(authorize.get("code_challenge_method")).toBe("S256");
  expect(authorize.get("scope")?.split(" ").sort()).toEqual(["offline_access", "openid", "profile"]);
  expect(authorize.get("redirect_uri")).toBe(`${calendar.config.appUrl}/auth/callback`);
  const exchange = hub.tokenRequests.find((r) => r.grant_type === "authorization_code")!;
  expect(exchange.client_auth).not.toBe("none");
});

test("the Hub is discovered at the first sign-in, not at start, and only once", async () => {
  hub.addUser("ana");
  await fetch(`${calendar.url}/healthz`);
  expect(hub.discoveryRequests).toBe(0);

  await signIn(calendar, hub, calendar.browser(), "ana");
  await signIn(calendar, hub, calendar.browser(), "ana");

  expect(hub.discoveryRequests).toBe(1);
});

test("after sign-in the User is back on the page they were opening", async () => {
  hub.addUser("ana");

  const page = await signIn(calendar, hub, calendar.browser(), "ana", "/?view=week&date=2026-06-15");

  expect(page.url).toBe(`${calendar.config.appUrl}/?view=week&date=2026-06-15`);
});

test("sign-in never returns to another site", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();

  const hubPage = await browser.get(`${calendar.config.appUrl}/auth/sign-in?return_to=//evil.example/x`);
  const page = await browser.post(hubPage.url, { username: "ana" });

  expect(page.url).toBe(`${calendar.config.appUrl}/`);
});

test("the username is refreshed at every sign-in, for every session of that User", async () => {
  const sub = hub.addUser("ana");
  const first = calendar.browser();
  await signIn(calendar, hub, first, "ana");

  hub.renameUser(sub, "ana.k");
  await signIn(calendar, hub, calendar.browser(), "ana.k");

  const me = await first.get(`${calendar.config.appUrl}/api/me`);
  expect(JSON.parse(me.body)).toEqual({ sub, username: "ana.k", timeZone: "UTC" });
});

test("a sign-in that comes back to a different browser is refused", async () => {
  hub.addUser("ana");
  const started = await calendar.browser().get(`${calendar.config.appUrl}/`);

  // Another browser, signed in to the Hub, completes that sign-in.
  const other = calendar.browser();
  const page = await other.post(started.url, { username: "ana" });

  expect(page.status).toBe(400);
  expect((await other.get(`${calendar.config.appUrl}/api/me`)).status).toBe(401);
});

test("without a session the API answers 401 and pages start sign-in", async () => {
  const browser = calendar.browser();

  const api = await browser.get(`${calendar.config.appUrl}/api/me`);
  const page = await browser.get(`${calendar.config.appUrl}/settings`);

  expect(api.status).toBe(401);
  expect(JSON.parse(api.body)).toEqual({ error: "sign_in_required" });
  expect(page.url.startsWith(`${hub.publicOrigin}/app-sign-in`)).toBe(true);
});

test("a sign-in while the Hub is still starting says so, and the next try goes through", async () => {
  hub.addUser("ana");
  hub.discoveryDown = true;
  const browser = calendar.browser();

  const first = await browser.get(`${calendar.config.appUrl}/`);
  expect(first.status).toBe(503);
  hub.discoveryDown = false;
  const page = await signIn(calendar, hub, browser, "ana");

  expect(page.status).toBe(200);
  expect(page.body).toContain("ana");
});

// Just after install the Hub reports Calendar healthy (it listens at once)
// while the migrations are still running; a browser can arrive then.
test("opening Calendar before its database is migrated waits for it, then starts sign-in", async () => {
  const proxy = await startDatabaseProxy(await createTestDatabase());
  await calendar.stop();
  calendar = await startCalendar({ hub, database: proxy.url });
  try {
    const opening = calendar.browser().get(`${calendar.config.appUrl}/`);
    setTimeout(() => proxy.forward(), 300);

    const page = await opening;

    expect(page.url.startsWith(`${hub.publicOrigin}/app-sign-in`)).toBe(true);
  } finally {
    await calendar.stop();
    await proxy.stop();
  }
});

test("while the database can't be migrated, pages and the API answer 503, never 500, and recover", async () => {
  const proxy = await startDatabaseProxy(await createTestDatabase());
  await calendar.stop();
  calendar = await startCalendar({ hub, database: proxy.url, startingWaitMs: 200 });
  try {
    const browser = calendar.browser();

    const page = await browser.get(`${calendar.config.appUrl}/`);
    const api = await browser.get(`${calendar.config.appUrl}/api/me`);

    expect(page.status).toBe(503);
    expect(page.headers.get("retry-after")).toBe("5");
    expect(api.status).toBe(503);
    expect(JSON.parse(api.body)).toEqual({ error: "starting" });
    expect((await fetch(`${calendar.url}/healthz`)).status).toBe(200);

    proxy.forward();
    await calendar.ready;
    hub.addUser("ana");
    expect((await signIn(calendar, hub, browser, "ana")).body).toContain("ana");
  } finally {
    await calendar.stop();
    await proxy.stop();
  }
});

import { afterEach, beforeEach, expect, test } from "vitest";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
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

test("a Sister App with an active Bearer token resolves the User and their default calendar", async () => {
  const sub = hub.addUser("ana");
  const { accessToken } = hub.issuePhoneToken(sub);

  const me = await fetch(`${calendar.url}/api/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(me.status).toBe(200);
  expect(await me.json()).toEqual({ sub, username: "ana", timeZone: "UTC" });

  const calendars = await fetch(`${calendar.url}/api/calendars`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(calendars.status).toBe(200);
  const body = (await calendars.json()) as { calendars: { name: string; isDefault: boolean }[] };
  expect(body.calendars).toHaveLength(1);
  expect(body.calendars[0]).toMatchObject({ name: "ana", isDefault: true });

  expect(hub.introspectRequests.at(-1)).toMatchObject({ token: accessToken });
  expect(hub.introspectRequests.at(-1)?.client_auth).not.toBe("none");
});

test("inactive, empty, and expired Bearer tokens are rejected with 401", async () => {
  const sub = hub.addUser("ana");
  const { accessToken } = hub.issuePhoneToken(sub);

  for (const header of ["Bearer unknown-token", "Bearer ", "Bearer"]) {
    const res = await fetch(`${calendar.url}/api/me`, { headers: { authorization: header } });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "sign_in_required" });
  }

  // Advance past the 15-minute access token lifetime.
  hub.clock.advance(16 * 60 * 1000);
  const expired = await fetch(`${calendar.url}/api/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(expired.status).toBe(401);
  expect(await expired.json()).toEqual({ error: "sign_in_required" });
});

test("revoked Bearer tokens and tokens of restricted or deleted Users are rejected with 401", async () => {
  const sub = hub.addUser("ana");
  const first = hub.issuePhoneToken(sub);
  expect((await fetch(`${calendar.url}/api/me`, { headers: { authorization: `Bearer ${first.accessToken}` } })).status).toBe(200);

  hub.revokeToken(first.refreshToken);
  const revoked = await fetch(`${calendar.url}/api/me`, {
    headers: { authorization: `Bearer ${first.accessToken}` },
  });
  expect(revoked.status).toBe(401);
  expect(await revoked.json()).toEqual({ error: "sign_in_required" });

  const second = hub.issuePhoneToken(sub);
  hub.restrict(sub);
  const restricted = await fetch(`${calendar.url}/api/me`, {
    headers: { authorization: `Bearer ${second.accessToken}` },
  });
  expect(restricted.status).toBe(401);

  hub.unrestrict(sub);
  expect((await fetch(`${calendar.url}/api/me`, { headers: { authorization: `Bearer ${second.accessToken}` } })).status).toBe(200);

  hub.deleteUser(sub);
  const deleted = await fetch(`${calendar.url}/api/me`, {
    headers: { authorization: `Bearer ${second.accessToken}` },
  });
  expect(deleted.status).toBe(401);
});

test("active tokens with a wrong client_id are rejected with 401", async () => {
  const sub = hub.addUser("ana");
  const webToken = hub.issuePhoneToken(sub, { clientId: calendar.config.oidc.clientId });
  const otherPhoneToken = hub.issuePhoneToken(sub, { clientId: "phone:org.example.other" });

  for (const accessToken of [webToken.accessToken, otherPhoneToken.accessToken]) {
    const res = await fetch(`${calendar.url}/api/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "sign_in_required" });
  }
});

test("an invalid Bearer token does not fall back to a browser session cookie", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, "ana");

  const res = await browser.get(`${calendar.config.appUrl}/api/me`, {
    headers: { authorization: "Bearer invalid-token" },
  });
  expect(res.status).toBe(401);
  expect(JSON.parse(res.body)).toEqual({ error: "sign_in_required" });
});

test("Bearer auth updates username from Hub while keeping the User's timeZone", async () => {
  const sub = hub.addUser("ana");
  const { accessToken } = hub.issuePhoneToken(sub);

  const patch = await fetch(`${calendar.url}/api/me`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ timeZone: "America/Chicago" }),
  });
  expect(patch.status).toBe(200);

  hub.renameUser(sub, "ana.k");
  const me = await fetch(`${calendar.url}/api/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(me.status).toBe(200);
  expect(await me.json()).toEqual({ sub, username: "ana.k", timeZone: "America/Chicago" });
});

test("when the Hub is unreachable during introspection, /api/* answers 503", async () => {
  const sub = hub.addUser("ana");
  const { accessToken } = hub.issuePhoneToken(sub);
  hub.discoveryDown = true;

  const res = await fetch(`${calendar.url}/api/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  expect(res.status).toBe(503);
  expect(res.headers.get("retry-after")).toBe("5");
  expect(await res.json()).toEqual({ error: "hub_unavailable" });
});

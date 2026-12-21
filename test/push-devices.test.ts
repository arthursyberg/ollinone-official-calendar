import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// The devices that get a User's notifications (Web Push subscriptions)
// and the VAPID key browsers subscribe with.

let hub: StandInHub;
let database: string;
let calendar: RunningCalendar;

beforeEach(async () => {
  subs.clear();
  hub = await startStandInHub();
  database = await createTestDatabase();
  calendar = await startCalendar({ hub, database });
  await calendar.ready;
});

afterEach(async () => {
  await calendar?.stop();
  await hub?.stop();
});

const subs = new Map<string, string>();

async function signedIn(username: string, on = calendar): Promise<{ sub: string; browser: Browser }> {
  const sub = subs.get(username) ?? hub.addUser(username);
  subs.set(username, sub);
  const browser = on.browser();
  await signIn(on, hub, browser, username);
  return { sub, browser };
}

function api(browser: Browser, method: string, path: string, body?: unknown, on = calendar) {
  return browser.json(method, `${on.config.appUrl}/api${path}`, body);
}

async function devices(browser: Browser, on = calendar) {
  const res = await api(browser, "GET", "/devices", undefined, on);
  expect(res.status).toBe(200);
  return JSON.parse(res.body) as { publicKey: string; devices: { id: string; name: string; endpoint: string }[] };
}

test("a browser subscribes with Calendar's VAPID key, a P-256 public key", async () => {
  const { browser } = await signedIn("ana");

  const { publicKey, devices: none } = await devices(browser);

  const raw = Buffer.from(publicKey, "base64url");
  expect(raw).toHaveLength(65);
  expect(raw[0]).toBe(4);
  expect(none).toEqual([]);
});

test("the VAPID key comes from the App's secret, so it survives Uninstall and reinstall", async () => {
  const { browser } = await signedIn("ana");
  const before = (await devices(browser)).publicKey;
  await calendar.stop();

  // Reinstalled: same database and secret, a new container.
  calendar = await startCalendar({ hub, database });
  await calendar.ready;
  const again = await signedIn("ana");
  expect((await devices(again.browser)).publicKey).toBe(before);

  // Another Hub's Calendar, with its own secret, has its own key.
  const other = await startCalendar({ hub, database: await createTestDatabase(), config: { appKey: "ab".repeat(32) } });
  try {
    await other.ready;
    const elsewhere = await signedIn("bo", other);
    expect((await devices(elsewhere.browser, other)).publicKey).not.toBe(before);
  } finally {
    await other.stop();
  }
});

test("a User registers a device, sees it listed, and removes it", async () => {
  const { browser } = await signedIn("ana");
  const subscription = calendar.push.subscribe();

  const created = await api(browser, "POST", "/devices", { ...subscription, name: "Firefox on Linux" });
  expect(created.status).toBe(201);
  const device = JSON.parse(created.body);
  expect(device).toEqual({
    id: expect.any(String),
    name: "Firefox on Linux",
    endpoint: subscription.endpoint,
    createdAt: calendar.clock.now().toISOString(),
    lastUsedAt: null,
  });
  expect((await devices(browser)).devices).toEqual([device]);

  // Subscribing again (the browser renews its subscription) doesn't add a second.
  expect((await api(browser, "POST", "/devices", { ...subscription, name: "Firefox on Linux" })).status).toBe(201);
  expect((await devices(browser)).devices).toHaveLength(1);

  expect((await api(browser, "DELETE", `/devices/${device.id}`)).status).toBe(204);
  expect((await devices(browser)).devices).toEqual([]);
  expect((await api(browser, "DELETE", `/devices/${device.id}`)).status).toBe(404);
});

test("each User sees and removes only their own devices", async () => {
  const ana = await signedIn("ana");
  const bo = await signedIn("bo");
  const res = await api(ana.browser, "POST", "/devices", { ...calendar.push.subscribe(), name: "Laptop" });
  const device = JSON.parse(res.body);

  expect((await devices(bo.browser)).devices).toEqual([]);
  expect((await api(bo.browser, "DELETE", `/devices/${device.id}`)).status).toBe(404);
  expect((await devices(ana.browser)).devices).toHaveLength(1);
});

test("a device that moves to another User (they signed in on that browser) is theirs alone", async () => {
  const ana = await signedIn("ana");
  const bo = await signedIn("bo");
  const subscription = calendar.push.subscribe();
  await api(ana.browser, "POST", "/devices", { ...subscription, name: "Shared PC" });

  expect((await api(bo.browser, "POST", "/devices", { ...subscription, name: "Shared PC" })).status).toBe(201);

  expect((await devices(ana.browser)).devices).toEqual([]);
  expect((await devices(bo.browser)).devices).toHaveLength(1);
});

test("a subscription must be an https endpoint with a P-256 key and a 16-byte secret", async () => {
  const { browser } = await signedIn("ana");
  const good = calendar.push.subscribe();
  for (const bad of [
    {},
    { ...good, endpoint: "http://push.test/send/x" },
    { ...good, endpoint: "not a url" },
    { ...good, keys: { ...good.keys, p256dh: Buffer.alloc(65, 1).toString("base64url").slice(0, 40) } },
    { ...good, keys: { ...good.keys, auth: Buffer.alloc(8).toString("base64url") } },
    { ...good, name: "x".repeat(201) },
  ]) {
    const res = await api(browser, "POST", "/devices", bad);
    expect(res.status, JSON.stringify(bad)).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: "invalid_device" });
  }
  expect((await devices(browser)).devices).toEqual([]);
});

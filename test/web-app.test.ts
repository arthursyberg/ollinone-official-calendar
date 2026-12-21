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

test("a signed-in User gets the browser app, told who they are, never cached", async () => {
  const sub = hub.addUser("ana");
  const browser = calendar.browser();

  const page = await signIn(calendar, hub, browser, "ana");

  expect(page.headers.get("cache-control")).toBe("no-store");
  const boot = page.body.match(/<script id="boot" type="application\/json">(.*?)<\/script>/)?.[1];
  expect(JSON.parse(boot!)).toEqual({ user: { sub, username: "ana", timeZone: "UTC" }, mail: false });
  const script = page.body.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  expect(script).toBeTruthy();
});

test("a username can't break out of the boot data", async () => {
  const sub = hub.addUser("ana");
  hub.renameUser(sub, "</script><script>alert(1)</script>");
  const browser = calendar.browser();

  const page = await signIn(calendar, hub, browser, "</script><script>alert(1)</script>");

  expect(page.body).not.toContain("<script>alert(1)");
});

test("the browser app's files are served without a session and cached for good", async () => {
  hub.addUser("ana");
  const page = await signIn(calendar, hub, calendar.browser(), "ana");
  const script = page.body.match(/src="(\/assets\/[^"]+\.js)"/)![1]!;

  const res = await calendar.browser().get(`${calendar.config.appUrl}${script}`);

  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toMatch(/javascript/);
  expect(res.headers.get("cache-control")).toContain("immutable");
});

test("only built files are served from /assets/", async () => {
  const browser = calendar.browser();

  for (const path of ["/assets/nope.js", "/assets/..%2Findex.html", "/assets/..%2F..%2Fpackage.json", "/assets/..%5C..%5Cpackage.json"]) {
    expect((await browser.get(`${calendar.config.appUrl}${path}`, { follow: false })).status, path).toBe(404);
  }
});

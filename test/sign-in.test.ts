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

test("a User opening Calendar signs in through the Hub and sees their username", async () => {
  hub.addUser("ana");
  const browser = calendar.browser();

  const page = await signIn(calendar, hub, browser, "ana");

  expect(page.status).toBe(200);
  expect(page.url).toBe(`${calendar.config.appUrl}/`);
  expect(page.body).toContain("ana");
});

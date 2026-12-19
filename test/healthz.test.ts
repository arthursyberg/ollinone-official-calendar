import { afterEach, expect, test } from "vitest";
import { manifest } from "./harness/manifest.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";

let calendar: RunningCalendar | undefined;
afterEach(async () => {
  await calendar?.stop();
  calendar = undefined;
});

test("health check answers 200 while the Hub and the database are unreachable", async () => {
  calendar = await startCalendar({ hub: "unreachable", database: "unreachable" });

  const res = await fetch(`${calendar.url}${manifest.web.healthCheck}`);

  expect(res.status).toBe(200);
});

test("health check reveals no version or error details", async () => {
  calendar = await startCalendar({ hub: "unreachable", database: "unreachable" });

  const res = await fetch(`${calendar.url}${manifest.web.healthCheck}`);

  expect(await res.text()).toBe("ok");
  expect(res.headers.get("server")).toBeNull();
  expect(res.headers.get("x-powered-by")).toBeNull();
});

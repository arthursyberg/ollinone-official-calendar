import { afterAll, beforeAll, expect, test } from "vitest";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

let hub: StandInHub;
let calendar: RunningCalendar;

beforeAll(async () => {
  hub = await startStandInHub();
  calendar = await startCalendar({ hub, database: "unreachable" });
});

afterAll(async () => {
  await calendar?.stop();
  await hub?.stop();
});

test("a validly signed Notice of an unknown type is confirmed with a 2xx", async () => {
  const res = await hub.sendNotice(calendar, { type: "user.renamed", subject: "42" });

  expect(res.status).toBeGreaterThanOrEqual(200);
  expect(res.status).toBeLessThan(300);
});

test("a Notice without a signature is rejected", async () => {
  const res = await hub.sendNotice(calendar, { type: "user.renamed" }, { signature: null });

  expect(res.status).toBe(401);
});

test("a Notice signed by another key is rejected", async () => {
  const res = await hub.sendNotice(calendar, { type: "user.renamed" }, { signWith: "another-key" });

  expect(res.status).toBe(401);
});

test("a Notice whose body was changed after signing is rejected", async () => {
  const res = await hub.sendNotice(calendar, { type: "user.renamed" }, { tamper: true });

  expect(res.status).toBe(401);
});

test("a garbled signature is rejected", async () => {
  const res = await hub.sendNotice(calendar, { type: "user.renamed" }, { signature: "not base64!" });

  expect(res.status).toBe(401);
});

test("a validly signed Notice addressed to another App is rejected", async () => {
  const res = await hub.sendNotice(calendar, { type: "user.renamed", app: "fyi.ollinone.helpwiki" });

  expect(res.status).toBe(400);
});

test("a validly signed body that isn't JSON is rejected", async () => {
  const res = await hub.sendNotice(calendar, { type: "user.renamed" }, { rawBody: "not json" });

  expect(res.status).toBe(400);
});

test("an oversized Notice is refused before anything else", async () => {
  const res = await hub.sendNotice(calendar, { type: "user.renamed" }, { rawBody: "x".repeat(65 * 1024) });

  expect(res.status).toBe(413);
});

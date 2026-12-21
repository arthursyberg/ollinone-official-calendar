import { afterEach, expect, test } from "vitest";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { startDatabaseProxy, type DatabaseProxy } from "./harness/database-proxy.ts";

const running: RunningCalendar[] = [];
let proxy: DatabaseProxy | undefined;

afterEach(async () => {
  await Promise.all(running.splice(0).map((c) => c.stop()));
  await proxy?.stop();
  proxy = undefined;
});

async function start(database: string) {
  const calendar = await startCalendar({ hub: "unreachable", database });
  running.push(calendar);
  return calendar;
}

test("migrates a fresh database at start", async () => {
  const calendar = await start(await createTestDatabase());

  await expect(calendar.ready).resolves.toBeUndefined();
});

test("starting again on an already migrated database is harmless", async () => {
  const database = await createTestDatabase();
  const first = await start(database);
  await first.ready;
  await first.stop();

  const second = await start(database);

  await expect(second.ready).resolves.toBeUndefined();
});

test("two Calendars starting on the same database at once both get ready", async () => {
  const database = await createTestDatabase();

  const [a, b] = await Promise.all([start(database), start(database)]);

  await expect(Promise.all([a.ready, b.ready])).resolves.toBeDefined();
});

test("keeps serving health and migrates once an unreachable database comes up", async () => {
  proxy = await startDatabaseProxy(await createTestDatabase());
  const calendar = await start(proxy.url);

  const notReadyYet = await Promise.race([calendar.ready.then(() => "ready"), wait(300).then(() => "waiting")]);
  expect(notReadyYet).toBe("waiting");
  expect((await fetch(`${calendar.url}/healthz`)).status).toBe(200);

  proxy.forward();

  await expect(calendar.ready).resolves.toBeUndefined();
});

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

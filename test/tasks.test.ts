import { afterEach, beforeEach, expect, test } from "vitest";
import type { Browser } from "./harness/browser.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Tasks through the JSON API: create, list by due date, complete, edit, delete.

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

async function signedIn(username: string): Promise<{ sub: string; browser: Browser }> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  await signIn(calendar, hub, browser, username);
  return { sub, browser };
}

function api(browser: Browser, method: string, path: string, body?: unknown) {
  return browser.json(method, `${calendar.config.appUrl}/api${path}`, body);
}

type Task = Record<string, unknown> & { id: string };

async function create(browser: Browser, task: Record<string, unknown>): Promise<Task> {
  const res = await api(browser, "POST", "/tasks", task);
  expect(res.status).toBe(201);
  return JSON.parse(res.body);
}

async function list(browser: Browser, query = ""): Promise<Task[]> {
  const res = await api(browser, "GET", `/tasks${query}`);
  expect(res.status).toBe(200);
  return JSON.parse(res.body).tasks;
}

test("a task can be created with only a title, and is listed as open", async () => {
  const { browser } = await signedIn("ana");

  const task = await create(browser, { title: "Buy milk" });

  expect(task).toEqual({
    id: expect.any(String),
    title: "Buy milk",
    notes: "",
    dueDate: null,
    dueTime: null,
    completed: false,
    completedAt: null,
  });
  expect(await list(browser)).toEqual([task]);
});

test("tasks due in a range are listed by due date and time, and undated tasks only in the full list", async () => {
  const { browser } = await signedIn("ana");
  const call = await create(browser, { title: "Call the bank", dueDate: "2026-06-16", dueTime: "14:30" });
  const report = await create(browser, { title: "Send report", dueDate: "2026-06-16" });
  const later = await create(browser, { title: "Renew passport", dueDate: "2026-07-01" });
  const someday = await create(browser, { title: "Learn Czech" });

  expect(call).toMatchObject({ dueDate: "2026-06-16", dueTime: "14:30" });
  expect((await list(browser, "?from=2026-06-15&to=2026-06-22")).map((t) => t.title)).toEqual(["Send report", "Call the bank"]);
  expect((await list(browser, "?from=2026-06-17&to=2026-07-01")).map((t) => t.id)).toEqual([]);
  expect((await list(browser)).map((t) => t.id)).toEqual([report.id, call.id, later.id, someday.id]);
});

test("a task is ticked off and reopened", async () => {
  const { browser } = await signedIn("ana");
  const task = await create(browser, { title: "Buy milk", dueDate: "2026-06-16" });

  const done = JSON.parse((await api(browser, "PATCH", `/tasks/${task.id}`, { completed: true })).body);
  expect(done).toMatchObject({ completed: true, completedAt: expect.any(String) });
  expect((await list(browser, "?from=2026-06-16&to=2026-06-17"))[0]).toMatchObject({ completed: true });

  const reopened = JSON.parse((await api(browser, "PATCH", `/tasks/${task.id}`, { completed: false })).body);
  expect(reopened).toMatchObject({ completed: false, completedAt: null });
});

test("a task is edited and deleted; clearing its date clears its time", async () => {
  const { browser } = await signedIn("ana");
  const task = await create(browser, { title: "Call", dueDate: "2026-06-16", dueTime: "09:00" });

  const res = await api(browser, "PATCH", `/tasks/${task.id}`, { title: "Call mum", notes: "Birthday", dueDate: null });
  expect(res.status).toBe(200);
  expect(JSON.parse(res.body)).toMatchObject({ title: "Call mum", notes: "Birthday", dueDate: null, dueTime: null });

  expect((await api(browser, "DELETE", `/tasks/${task.id}`)).status).toBe(204);
  expect((await api(browser, "GET", `/tasks/${task.id}`)).status).toBe(404);
  expect(await list(browser)).toEqual([]);
});

test("bad task input is refused and changes nothing", async () => {
  const { browser } = await signedIn("ana");
  const task = await create(browser, { title: "Buy milk", dueDate: "2026-06-16" });

  for (const body of [{ dueTime: "09:00" }, { dueDate: "2026-02-30" }, { dueDate: "16/06/2026" }, { title: 5 }]) {
    expect((await api(browser, "POST", "/tasks", body)).status).toBe(400);
  }
  for (const body of [{ dueTime: "25:00" }, { completed: "yes" }, { dueDate: null, dueTime: "09:00" }]) {
    expect((await api(browser, "PATCH", `/tasks/${task.id}`, body)).status).toBe(400);
  }
  expect((await api(browser, "GET", "/tasks?from=2026-06-16")).status).toBe(400);
  expect(await list(browser)).toEqual([task]);
});

test("a User can't see, change or delete someone else's tasks", async () => {
  const { browser: ana } = await signedIn("ana");
  const { browser: ben } = await signedIn("ben");
  const task = await create(ana, { title: "Secret plan", dueDate: "2026-06-16" });

  expect(await list(ben)).toEqual([]);
  expect((await api(ben, "GET", `/tasks/${task.id}`)).status).toBe(404);
  expect((await api(ben, "PATCH", `/tasks/${task.id}`, { completed: true })).status).toBe(404);
  expect((await api(ben, "DELETE", `/tasks/${task.id}`)).status).toBe(404);
  expect(await list(ana)).toEqual([task]);
});

test("tasks need a session", async () => {
  expect((await calendar.browser().json("GET", `${calendar.config.appUrl}/api/tasks`)).status).toBe(401);
});

test("User Deletion erases the User's tasks", async () => {
  const { sub, browser } = await signedIn("ana");
  await create(browser, { title: "Buy milk", dueDate: "2026-06-16" });
  await create(browser, { title: "Learn Czech" });

  hub.deleteUser(sub);
  expect((await hub.sendNotice(calendar, { type: "user.deleted", subject: sub })).status).toBe(204);

  hub.restoreUser(sub, "ana");
  const again = calendar.browser();
  await signIn(calendar, hub, again, "ana");
  expect(await list(again)).toEqual([]);
});

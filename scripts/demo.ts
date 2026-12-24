/**
 * A local demo of Calendar for working on the browser app: a throwaway
 * Postgres (Docker), the test suite's stand-in Hub, and Calendar at
 * http://localhost:5180 with a household of three people and a believable
 * month of events. Sign in on the stand-in Hub's page as `ana` (or `ben`,
 * `cleo`).
 *
 *   npm run build:web && node scripts/demo.ts
 *
 * Development only: never part of the image.
 */
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { startServer } from "../src/server.ts";
import type { Config } from "../src/config.ts";
import { Browser } from "../test/harness/browser.ts";
import { TestClock } from "../test/harness/clock.ts";
import { manifest } from "../test/harness/manifest.ts";
import { signIn } from "../test/harness/sign-in.ts";
import { startStandInHub } from "../test/harness/stand-in-hub.ts";

const PORT = Number(process.env.DEMO_PORT ?? 5180);
const ZONE = process.env.DEMO_ZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

class RealClock extends TestClock {
  override now() {
    return new Date();
  }
}

const db = await new PostgreSqlContainer("postgres:17-alpine").start();
const clock = new RealClock();
const hub = await startStandInHub({ clock });
const appUrl = `http://localhost:${PORT}`;
const config: Config = {
  port: PORT,
  appUrl,
  databaseUrl: db.getConnectionUri(),
  oidc: { clientId: manifest.id, clientSecret: "demo", issuer: hub.issuer, discoveryUrl: hub.discoveryUrl },
  noticeKey: hub.noticeKey,
  defaultTimeZone: ZONE,
};
hub.registerApp({ clientId: manifest.id, clientSecret: "demo", appUrl });
const server = await startServer(config, { clock, log: () => {} });
await server.ready;

const people: Record<string, Browser> = {};
for (const name of ["ana", "ben", "cleo"]) {
  hub.addUser(name);
  const browser = new Browser({}, appUrl);
  await signIn({ config } as never, hub, browser, name);
  people[name] = browser;
}

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await people[who]!.json(method, `${appUrl}/api${path}`, body);
  if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${res.body}`);
  return res.body ? JSON.parse(res.body) : null;
}

for (const who of Object.keys(people)) await call(who, "PATCH", "/me", { timeZone: ZONE });

// Wall-clock instants in ZONE, `day` days from today.
const today = new Date();
function at(day: number, hh: number, mm = 0): string {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + day, hh, mm);
  return d.toISOString();
}
function date(day: number): string {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + day);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const { calendars } = await call("ana", "GET", "/calendars");
const anaHome = calendars[0].id;
await call("ana", "PATCH", `/calendars/${anaHome}`, { name: "Ana", color: "#c8553d" });
const family = await call("ana", "POST", "/calendars", { name: "Family", color: "#5b8e7d", description: "Everyone at home" });
const meals = await call("ana", "POST", "/calendars", { name: "Meals", color: "#e0a458" });
for (const who of ["ben", "cleo"]) {
  await call("ana", "POST", `/calendars/${family.id}/shares`, { username: who, role: "editor" });
}
const benCal = (await call("ben", "GET", "/calendars")).calendars.find((c: { role: string }) => c.role === "owner");
await call("ben", "PATCH", `/calendars/${benCal.id}`, { name: "Ben", color: "#4a6fa5" });
await call("ben", "POST", `/calendars/${benCal.id}/shares`, { username: "ana", role: "viewer" });

const ev = (who: string, calendarId: string, f: Record<string, unknown>) =>
  call(who, "POST", "/events", { calendarId, timeZone: ZONE, ...f });

const offset = -((today.getDay() + 6) % 7); // Monday of this week
for (let w = -1; w <= 3; w++) {
  const m = offset + w * 7;
  await ev("ana", family.id, { title: "Pancake Sunday", start: at(m + 6, 9, 30), end: at(m + 6, 11) });
  await ev("ana", meals.id, { title: "Pasta night", start: at(m + 2, 18, 30), end: at(m + 2, 19, 30) });
  await ev("ana", meals.id, { title: "Taco Tuesday", start: at(m + 1, 18), end: at(m + 1, 19) });
  await ev("ben", benCal.id, { title: "Climbing", start: at(m + 3, 19), end: at(m + 3, 21), location: "The Wall" });
}
await ev("ana", anaHome, { title: "Yoga", start: at(offset, 7), end: at(offset, 8), rrule: "FREQ=WEEKLY;BYDAY=MO,WE,FR" });
await ev("ana", family.id, { title: "Bins out", start: at(offset + 3, 20), end: at(offset + 3, 20, 15), rrule: "FREQ=WEEKLY" });
await ev("ana", family.id, { title: "Grandma visiting", allDay: true, start: date(offset + 4), end: date(offset + 7) });
await ev("ana", family.id, { title: "Cleo's piano recital", start: at(offset + 2, 17), end: at(offset + 2, 18, 30), location: "Town hall" });
await ev("ana", anaHome, { title: "Dentist", start: at(offset + 1, 10), end: at(offset + 1, 10, 45), location: "Dr. Okafor" });
await ev("ana", anaHome, { title: "Coffee with Mira", start: at(offset + 1, 10, 30), end: at(offset + 1, 11, 30) });
await ev("ana", family.id, { title: "School run", start: at(offset, 8, 15), end: at(offset, 8, 45), rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" });
await ev("ben", benCal.id, { title: "Standup", start: at(offset, 9, 30), end: at(offset, 9, 45), rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" });
await ev("ana", anaHome, { title: "Book club", start: at(offset + 3, 19, 30), end: at(offset + 3, 21), location: "Mira's place" });
await ev("ana", family.id, { title: "Farmers market", start: at(offset + 5, 9), end: at(offset + 5, 10, 30), location: "Main square" });
await ev("ana", family.id, { title: "Car service", start: at(offset + 8, 8, 30), end: at(offset + 8, 9, 30) });
await ev("ana", family.id, { title: "Summer trip", allDay: true, start: date(offset + 15), end: date(offset + 20) });
await ev("ben", benCal.id, { title: "Ben's birthday 🎂", allDay: true, start: date(offset + 10), end: date(offset + 11) });
await call("ana", "POST", "/tasks", { title: "Book the plumber", due: date(1) }).catch(() => {});
await call("ana", "POST", "/tasks", { title: "Water the plants", due: date(0) }).catch(() => {});

hub.signInAs = process.env.DEMO_USER ?? "ana";
console.log(`Calendar demo: ${appUrl}  (signed in as ${process.env.DEMO_USER ?? "ana"}; DEMO_USER=ben or cleo for others)`);

const stop = async () => {
  await server.stop();
  await hub.stop();
  await db.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

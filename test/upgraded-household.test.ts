import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterEach, beforeEach, expect, test } from "vitest";
import { runMigrations } from "../src/db/migrate.ts";
import { startCalendar, type RunningCalendar } from "./harness/calendar.ts";
import { api, ok, signedIn } from "./harness/people.ts";
import { createTestDatabase } from "./harness/postgres.ts";
import { signIn } from "./harness/sign-in.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Upgrading an existing v0.1.0 (pre-0019_household.sql) household database
// preserves household calendars, shares, and events, recolors the old default
// terracotta swatch to cobalt, removes legacy non-household data/endpoints,
// and keeps event CRUD and selective sharing working.

const DRIZZLE_DIR = fileURLToPath(new URL("../drizzle", import.meta.url));
const PRE_HOUSEHOLD_COUNT = 19; // 0000_sign_in through 0018_reader_locales

let hub: StandInHub;
let calendar: RunningCalendar | undefined;
let tempDirs: string[] = [];

beforeEach(async () => {
  hub = await startStandInHub();
});

afterEach(async () => {
  await calendar?.stop();
  calendar = undefined;
  await hub?.stop();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * Applies only migrations 0000..0018 using Drizzle's own migrator against a
 * temporary copy with a truncated journal, so `drizzle.__drizzle_migrations`
 * matches a real v0.1.0 database before `runMigrations` upgrades it.
 */
async function migrateToPreHousehold(pool: pg.Pool): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "cal-pre0019-"));
  tempDirs.push(dir);

  const journalRaw = await readFile(join(DRIZZLE_DIR, "meta", "_journal.json"), "utf8");
  const journal = JSON.parse(journalRaw) as { version: string; dialect: string; entries: { tag: string }[] };
  const preEntries = journal.entries.slice(0, PRE_HOUSEHOLD_COUNT);
  expect(preEntries.at(-1)?.tag).toBe("0018_reader_locales");

  await cp(join(DRIZZLE_DIR, "meta"), join(dir, "meta"), { recursive: true });
  await writeFile(join(dir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: preEntries }));
  for (const entry of preEntries) {
    await cp(join(DRIZZLE_DIR, `${entry.tag}.sql`), join(dir, `${entry.tag}.sql`));
  }

  const client = await pool.connect();
  try {
    await migrate(drizzle({ client }), { migrationsFolder: dir });
  } finally {
    client.release();
  }
}

interface SeededIds {
  anaSub: string;
  benSub: string;
  anaDefaultCalId: string;
  familyCalId: string;
  workCalId: string;
  benDefaultCalId: string;
  anaEventId: string;
  familyEventId: string;
}

async function seedPreHouseholdDatabase(pool: pg.Pool, anaSub: string, benSub: string): Promise<SeededIds> {
  const now = "2026-06-01T10:00:00Z";
  const anaDefaultCalId = "11111111-1111-4111-8111-111111111111";
  const familyCalId = "22222222-2222-4222-8222-222222222222";
  const workCalId = "33333333-3333-4333-8333-333333333333";
  const benDefaultCalId = "44444444-4444-4444-8444-444444444444";
  const anaEventId = "55555555-5555-4555-8555-555555555555";
  const familyEventId = "66666666-6666-4666-8666-666666666666";
  const bookingPageId = "77777777-7777-4777-8777-777777777777";

  await pool.query(
    `INSERT INTO users (sub, username, time_zone, locale, created_at) VALUES
      ($1, 'ana', 'UTC', 'en-GB', $3),
      ($2, 'ben', 'UTC', 'en-US', $3)`,
    [anaSub, benSub, now],
  );

  await pool.query(
    `INSERT INTO calendars (id, owner_sub, name, color, description, is_default, created_at) VALUES
      ($1, $5, 'ana', '#c8553d', '', true, $7),
      ($2, $5, 'Family', '#0b8043', 'Shared household events', false, $7),
      ($3, $5, 'Work', '#c8553d', 'Ana work calendar', false, $7),
      ($4, $6, 'ben', '#c8553d', '', true, $7)`,
    [anaDefaultCalId, familyCalId, workCalId, benDefaultCalId, anaSub, benSub, now],
  );

  // Ben has a custom preference on Family using the old default color #c8553d and legacy default_reminders.
  await pool.query(
    `INSERT INTO calendar_preferences (sub, calendar_id, position, hidden, color, default_reminders) VALUES
      ($1, $3, 0, false, NULL, '{15,60}'),
      ($2, $4, 1, false, '#c8553d', '{10}')`,
    [anaSub, benSub, anaDefaultCalId, familyCalId],
  );

  await pool.query(
    `INSERT INTO calendar_shares (calendar_id, sub, role, created_at) VALUES
      ($1, $2, 'editor', $3)`,
    [familyCalId, benSub, now],
  );

  await pool.query(
    `INSERT INTO events (
      id, calendar_id, title, starts_at, ends_at, time_zone, end_time_zone,
      all_day, location, description, show_as, visibility, silence_notifications,
      created_by, created_at, updated_at
    ) VALUES
      ($1, $3, 'Dentist', '2026-06-16T09:00:00Z', '2026-06-16T10:00:00Z', 'UTC', 'UTC',
       false, 'Clinic', 'Annual checkup', 'busy', 'default', true, $5, $6, $6),
      ($2, $4, 'Family Dinner', '2026-06-17T18:00:00Z', '2026-06-17T20:00:00Z', 'UTC', 'UTC',
       false, 'Home', 'Pasta night', 'busy', 'default', false, $5, $6, $6)`,
    [anaEventId, familyEventId, anaDefaultCalId, familyCalId, anaSub, now],
  );

  // Seed legacy non-household tables that 0019_household.sql must drop.
  await pool.query(
    `INSERT INTO booking_pages (
      id, owner_sub, token, title, durations, windows, time_zone, horizon_days, calendar_ids, calendar_id, created_at
    ) VALUES ($1, $2, 'ana-office', 'Office Hours', '{30}', '{}'::jsonb, 'UTC', 14, $3::uuid[], $4, $5)`,
    [bookingPageId, anaSub, `{${anaDefaultCalId}}`, anaDefaultCalId, now],
  );
  await pool.query(
    `INSERT INTO bookings (page_id, token, starts_at, ends_at, name, email, status, event_id, locale, created_at)
     VALUES ($1, 'book-tok-1', '2026-06-18T14:00:00Z', '2026-06-18T14:30:00Z', 'Outsider', 'out@example.com', 'confirmed', $2, 'en', $3)`,
    [bookingPageId, anaEventId, now],
  );
  await pool.query(
    `INSERT INTO event_email_guests (event_id, email, token, response, created_at)
     VALUES ($1, 'guest@example.com', 'email-tok-1', 'accepted', $2)`,
    [anaEventId, now],
  );
  await pool.query(
    `INSERT INTO event_reminders (event_id, sub, minutes) VALUES ($1, $2, '{15}')`,
    [anaEventId, anaSub],
  );
  await pool.query(
    `INSERT INTO mail_outbox ("to", subject, text, next_attempt_at, created_at)
     VALUES ('guest@example.com', 'Invite', 'You are invited', $1, $1)`,
    [now],
  );
  await pool.query(
    `INSERT INTO notification_jobs (sub, key, due_at, payload)
     VALUES ($1, 'job-1', $2, '{"kind":"reminder"}'::jsonb)`,
    [anaSub, now],
  );
  await pool.query(
    `INSERT INTO notification_preferences (sub, reminders, invitations, changes, answers)
     VALUES ($1, true, true, true, true)`,
    [anaSub],
  );
  await pool.query(
    `INSERT INTO push_devices (sub, endpoint, p256dh, auth, name, created_at)
     VALUES ($1, 'https://push.example.com/sub/1', 'key', 'auth', 'Phone', $2)`,
    [anaSub, now],
  );
  await pool.query(`INSERT INTO reminder_sweep (id, swept_until) VALUES (1, $1)`, [now]);

  return { anaSub, benSub, anaDefaultCalId, familyCalId, workCalId, benDefaultCalId, anaEventId, familyEventId };
}

test("upgrading a pre-household database preserves household data, recolors old defaults, and keeps CRUD and selective sharing working", async () => {
  const anaSub = hub.addUser("ana");
  const benSub = hub.addUser("ben");

  const database = await createTestDatabase();
  const pool = new pg.Pool({ connectionString: database });
  let seeded: SeededIds;
  try {
    await migrateToPreHousehold(pool);
    seeded = await seedPreHouseholdDatabase(pool, anaSub, benSub);
    await runMigrations(pool);
  } finally {
    await pool.end();
  }

  calendar = await startCalendar({ hub, database });
  await calendar.ready;

  const anaBrowser = calendar.browser();
  await signIn(calendar, hub, anaBrowser, "ana");
  const benBrowser = calendar.browser();
  await signIn(calendar, hub, benBrowser, "ben");

  // 1. Existing calendars, recolored old default (#c8553d -> #3d56d6), and shares are preserved.
  const anaCals = (await ok(anaBrowser, "GET", "/calendars")).calendars as {
    id: string;
    name: string;
    color: string;
    role: string;
  }[];
  expect(anaCals.find((c) => c.id === seeded.anaDefaultCalId)).toMatchObject({
    name: "ana",
    color: "#3d56d6",
    role: "owner",
  });
  expect(anaCals.find((c) => c.id === seeded.familyCalId)).toMatchObject({
    name: "Family",
    color: "#0b8043",
    role: "owner",
  });
  expect(anaCals.find((c) => c.id === seeded.workCalId)).toMatchObject({
    name: "Work",
    color: "#3d56d6",
    role: "owner",
  });

  const familyShares = (await ok(anaBrowser, "GET", `/calendars/${seeded.familyCalId}/shares`)).shares as {
    sub: string;
    username: string;
    role: string;
  }[];
  expect(familyShares).toEqual([{ sub: benSub, username: "ben", role: "editor" }]);

  const benCals = (await ok(benBrowser, "GET", "/calendars")).calendars as {
    id: string;
    name: string;
    color: string;
    role: string;
  }[];
  expect(benCals.find((c) => c.id === seeded.benDefaultCalId)).toMatchObject({
    name: "ben",
    color: "#3d56d6",
    role: "owner",
  });
  expect(benCals.find((c) => c.id === seeded.familyCalId)).toMatchObject({
    name: "Family",
    color: "#3d56d6",
    role: "editor",
  });

  // 2. Existing events are preserved without legacy notification/reminder/email-guest fields.
  const weekQuery = new URLSearchParams({
    start: "2026-06-15T00:00:00Z",
    end: "2026-06-22T00:00:00Z",
    timeZone: "UTC",
  });
  const anaOccs = (await ok(anaBrowser, "GET", `/occurrences?${weekQuery}`)).occurrences as {
    eventId: string;
    title: string;
  }[];
  expect(anaOccs.map((o) => o.title).sort()).toEqual(["Dentist", "Family Dinner"]);

  const dentist = (await ok(anaBrowser, "GET", `/events/${seeded.anaEventId}`)) as Record<string, unknown>;
  expect(dentist).toMatchObject({ id: seeded.anaEventId, title: "Dentist", location: "Clinic" });
  expect(dentist).not.toHaveProperty("silenceNotifications");
  expect(dentist).not.toHaveProperty("reminders");
  expect(dentist).not.toHaveProperty("emailGuests");

  // 3. Event creation and editing work on the upgraded household.
  const created = (await ok(benBrowser, "POST", "/events", {
    calendarId: seeded.familyCalId,
    title: "Grocery Run",
    start: "2026-06-18T11:00:00Z",
    end: "2026-06-18T12:00:00Z",
    timeZone: "UTC",
  })) as { id: string; title: string; calendarId: string };
  expect(created.calendarId).toBe(seeded.familyCalId);

  const updated = (await ok(anaBrowser, "PATCH", `/events/${seeded.anaEventId}`, {
    title: "Dentist (rescheduled)",
    location: "Downtown Clinic",
  })) as { title: string; location: string };
  expect(updated).toMatchObject({ title: "Dentist (rescheduled)", location: "Downtown Clinic" });

  // 4. Selective calendar sharing: sharing and revoking Work leaves Family untouched.
  await ok(anaBrowser, "POST", "/events", {
    calendarId: seeded.workCalId,
    title: "Sprint Planning",
    start: "2026-06-19T09:00:00Z",
    end: "2026-06-19T10:00:00Z",
    timeZone: "UTC",
  });
  await ok(anaBrowser, "POST", `/calendars/${seeded.workCalId}/shares`, {
    username: "ben",
    role: "viewer",
  });

  const benOccsShared = (await ok(benBrowser, "GET", `/occurrences?${weekQuery}`)).occurrences as {
    title: string;
  }[];
  expect(benOccsShared.map((o) => o.title).sort()).toEqual(["Family Dinner", "Grocery Run", "Sprint Planning"]);

  // Revoke Ben's share on Work; Family's share, color preference, and events must stay intact.
  await ok(anaBrowser, "DELETE", `/calendars/${seeded.workCalId}/shares/${benSub}`);

  const benCalsAfterRevoke = (await ok(benBrowser, "GET", "/calendars")).calendars as { id: string; role: string }[];
  expect(benCalsAfterRevoke.map((c) => c.id)).not.toContain(seeded.workCalId);
  expect(benCalsAfterRevoke.find((c) => c.id === seeded.familyCalId)).toMatchObject({
    id: seeded.familyCalId,
    role: "editor",
  });

  const benOccsAfterRevoke = (await ok(benBrowser, "GET", `/occurrences?${weekQuery}`)).occurrences as {
    title: string;
  }[];
  expect(benOccsAfterRevoke.map((o) => o.title).sort()).toEqual(["Family Dinner", "Grocery Run"]);
});

test("contradictory legacy endpoints are gone and legacy fields cannot be re-enabled", async () => {
  const database = await createTestDatabase();
  calendar = await startCalendar({ hub, database });
  await calendar.ready;

  const ana = await signedIn(calendar, hub, "ana");
  const cy = await signedIn(calendar, hub, "cy");

  // Removed non-household endpoints all return 404.
  for (const [method, path, body] of [
    ["GET", "/booking-pages", undefined],
    ["POST", "/booking-pages", { title: "Office Hours" }],
    ["GET", "/bookings", undefined],
    ["POST", "/bookings", { token: "t" }],
    ["GET", "/push-devices", undefined],
    ["POST", "/push-devices", { endpoint: "https://push.example.com/1" }],
    ["GET", "/notifications", undefined],
    ["GET", "/notification-preferences", undefined],
    ["PUT", "/notification-preferences", { reminders: true }],
    ["GET", "/reminders", undefined],
  ] as const) {
    const res = await api(ana, method, path, body);
    expect(res.status, `${method} /api${path}`).toBe(404);
  }

  // Passing legacy fields to calendar/event endpoints does not persist or return them.
  const calRes = await api(ana, "POST", "/calendars", {
    name: "Household",
    color: "#3d56d6",
    defaultReminders: [15, 60],
  });
  expect(calRes.status).toBe(201);
  const createdCal = JSON.parse(calRes.body) as Record<string, unknown>;
  expect(createdCal).not.toHaveProperty("defaultReminders");

  const patchedCal = (await ok(ana, "PATCH", `/calendars/${createdCal.id}`, {
    name: "Household Updated",
    defaultReminders: [30],
  })) as Record<string, unknown>;
  expect(patchedCal).not.toHaveProperty("defaultReminders");

  const eventRes = await api(ana, "POST", "/events", {
    calendarId: createdCal.id,
    title: "Dinner",
    start: "2026-06-16T18:00:00Z",
    end: "2026-06-16T19:00:00Z",
    timeZone: "UTC",
    guests: [cy.username],
    emailGuests: ["outsider@example.com"],
    reminders: [15],
    silenceNotifications: true,
  });
  expect(eventRes.status).toBe(201);
  const createdEvent = JSON.parse(eventRes.body) as Record<string, unknown>;
  expect(createdEvent).not.toHaveProperty("emailGuests");
  expect(createdEvent).not.toHaveProperty("reminders");
  expect(createdEvent).not.toHaveProperty("silenceNotifications");

  const patchedEvent = (await ok(ana, "PATCH", `/events/${createdEvent.id}`, {
    title: "Dinner Updated",
    emailGuests: ["another@example.com"],
    reminders: [5],
    silenceNotifications: true,
  })) as Record<string, unknown>;
  expect(patchedEvent).not.toHaveProperty("emailGuests");
  expect(patchedEvent).not.toHaveProperty("reminders");
  expect(patchedEvent).not.toHaveProperty("silenceNotifications");

  const fetchedEvent = (await ok(ana, "GET", `/events/${createdEvent.id}`)) as Record<string, unknown>;
  expect(fetchedEvent).not.toHaveProperty("emailGuests");
  expect(fetchedEvent).not.toHaveProperty("reminders");
  expect(fetchedEvent).not.toHaveProperty("silenceNotifications");
  expect((fetchedEvent.guests as { username: string }[]).map((g) => g.username)).toEqual(["cy"]);
});

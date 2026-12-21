import { expect } from "vitest";
import type { Browser } from "./browser.ts";
import type { RunningCalendar } from "./calendar.ts";
import type { BrowserSubscription } from "./push-service.ts";
import { signIn } from "./sign-in.ts";
import type { StandInHub } from "./stand-in-hub.ts";

/**
 * Helpers for API tests: a signed-in User and calls to Calendar's JSON API
 * as that User's browser.
 */

export interface Person {
  sub: string;
  username: string;
  browser: Browser;
}

/** A Person or just their browser (one made by `calendar.browser()`). */
export type Who = Person | Browser;

/**
 * Adds `username` to the Hub and signs them in to Calendar in a fresh
 * browser; with `timeZone`, also sets their zone (`PATCH /api/me`); with
 * `language`, the browser sends it as `Accept-Language` from the start.
 */
export async function signedIn(
  calendar: RunningCalendar,
  hub: StandInHub,
  username: string,
  options: { timeZone?: string; language?: string } = {},
): Promise<Person> {
  const sub = hub.addUser(username);
  const browser = calendar.browser();
  browser.language = options.language;
  await signIn(calendar, hub, browser, username);
  const person = { sub, username, browser };
  if (options.timeZone) await ok(person, "PATCH", "/me", { timeZone: options.timeZone });
  return person;
}

export interface PersonWithDevice extends Person {
  /** Their device's push subscription, registered with Calendar; `calendar.push.received` holds what it got. */
  device: BrowserSubscription;
}

/** Registers a device for Web Push ("{username}'s laptop") for `person`. */
export async function withDevice(calendar: RunningCalendar, person: Person): Promise<PersonWithDevice> {
  const device = calendar.push.subscribe();
  const res = await api(person, "POST", "/devices", { ...device, name: `${person.username}'s laptop` });
  expect(res.status, res.body).toBe(201);
  return { ...person, device };
}

/** `signedIn`, then `withDevice`. */
export async function signedInWithDevice(
  calendar: RunningCalendar,
  hub: StandInHub,
  username: string,
  options: { language?: string } = {},
): Promise<PersonWithDevice> {
  return withDevice(calendar, await signedIn(calendar, hub, username, options));
}

/** The payloads `person`'s device has received so far; only those of `type` if given. */
// The payload's shape is the test's to know.
export function pushesTo(calendar: RunningCalendar, person: PersonWithDevice, type?: string): any[] {
  return calendar.push.received
    .filter((p) => p.endpoint === person.device.endpoint && (type === undefined || p.payload.type === type))
    .map((p) => p.payload);
}

function browserOf(who: Who): Browser {
  return "browser" in who ? who.browser : who;
}

/** Calls `/api<path>` as `who`, answering the raw response. */
export function api(who: Who, method: string, path: string, body?: unknown) {
  const browser = browserOf(who);
  if (!browser.appUrl) throw new Error("api() needs a browser made by calendar.browser()");
  return browser.json(method, `${browser.appUrl}/api${path}`, body);
}

/** Calls `/api<path>` as `who`, expects success and answers the parsed body (null when empty). */
// The body's shape is the test's to know.
export async function ok(who: Who, method: string, path: string, body?: unknown): Promise<any> {
  const res = await api(who, method, path, body);
  expect(res.status, `${method} ${path}: ${res.body}`).toBeLessThan(300);
  return res.body ? JSON.parse(res.body) : null;
}

/** The event JSON fields most tests read; ask for more with the type parameter. */
export interface CreatedEvent {
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
}

/**
 * Creates an event as `who` (`POST /api/events`): by default "Event" on
 * 16 June 2026, 09:00–10:00 UTC, on the default calendar; `fields` override.
 */
export async function createEvent<T = CreatedEvent>(who: Who, fields: Record<string, unknown> = {}): Promise<T> {
  const res = await api(who, "POST", "/events", {
    title: "Event",
    start: "2026-06-16T09:00:00Z",
    end: "2026-06-16T10:00:00Z",
    timeZone: "UTC",
    ...fields,
  });
  expect(res.status, `POST /events: ${res.body}`).toBe(201);
  return JSON.parse(res.body) as T;
}

/**
 * `createEvent` with a test file's own defaults, e.g.
 * `const createEvent = eventCreator<EventJson>({ title: "Planning", location: "Room 4" })`.
 */
export function eventCreator<T = CreatedEvent>(defaults: Record<string, unknown>) {
  return (who: Who, fields: Record<string, unknown> = {}) => createEvent<T>(who, { ...defaults, ...fields });
}

/** The id of `who`'s own default calendar. */
export async function defaultCalendar(who: Who): Promise<string> {
  const { calendars } = await ok(who, "GET", "/calendars");
  return (calendars as { id: string; isDefault: boolean; role: string }[]).find((c) => c.isDefault && c.role === "owner")!.id;
}

/**
 * How long a test waits to show that something did *not* happen (a push,
 * an email, a live update): long enough for the workers (every 50 ms in
 * tests) and the live streams to have acted several times. These are the
 * only fixed sleeps in the suite; use `quiet()`, never a literal.
 */
export const QUIET_MS = 600;

/** Waits `QUIET_MS`. */
export function quiet(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, QUIET_MS));
}

import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isUuid, type Calendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { bookingPages, bookings, events, notificationJobs, users } from "./db/schema.ts";
import { busyBlocks, eventRecords, mergeIntervals, type Interval } from "./free-busy.ts";
import type { Mail, OutgoingMail } from "./mail.ts";
import { describeTime, normalizeEmail } from "./outside-guests.ts";
import { formats, t, type MessageKey } from "./i18n.ts";
import type { User } from "./sessions.ts";
import { canonicalTimeZone, DAY_MS, instantAt, wallTime } from "./time.ts";

/**
 * Booking pages (#19). A User publishes a page (`/book/<token>`, served by
 * `src/book.ts` without a session) offering slots of their chosen
 * durations inside weekly availability windows on the page's zone's wall
 * clock, at least `minimumNotice` minutes ahead and starting within
 * `horizonDays`, and free with `bufferBefore`/`bufferAfter` minutes around
 * them. "Free" is #15's free/busy (`eventRecords` + `busyBlocks` from
 * `src/free-busy.ts`): busy events of the chosen calendars (only those the
 * owner can still see), of the calendar bookings land in, and the owner's
 * undeclined invitations when their default calendar is among those, plus
 * bookings still waiting for approval on any of the owner's pages. The
 * public page shows nothing but those slots.
 *
 * A booker gives a name (and, only when mail is set up, optionally an
 * email address) and gets a link (`/booking/<token>`) to see and cancel
 * the booking. Auto-confirmed bookings become events at once (on
 * `calendarId`, else the owner's default calendar); with
 * `requiresApproval` they wait as `pending` until the owner approves
 * (making the event) or declines. Bookings are made under a per-owner
 * advisory lock and the slot is checked again inside it, so two bookers
 * can't take one slot. The owner gets a push (`notification_jobs`, type
 * `booking`); the booker an email when they gave one.
 */
export interface BookingPages {
  list(user: User): Promise<BookingPage[]>;
  get(user: User, id: string): Promise<BookingPage | null>;
  /** "invalid" when a calendar named isn't one the User may use (busy calendars: any they see; `calendarId`: one they edit). */
  create(user: User, input: BookingPageInput): Promise<BookingPage | "invalid">;
  update(user: User, id: string, changes: Partial<BookingPageInput>): Promise<BookingPage | "invalid" | "not-found">;
  remove(user: User, id: string): Promise<boolean>;
  /** A new link; the old one stops working at once. */
  resetLink(user: User, id: string): Promise<BookingPage | null>;
  /** The User's bookings that haven't ended (pending and confirmed), soonest first. */
  bookings(user: User): Promise<Booking[]>;
  approve(user: User, bookingId: string): Promise<Booking | "not-found" | "conflict">;
  decline(user: User, bookingId: string): Promise<Booking | "not-found" | "conflict">;

  /** What the public link shows (null: no such page, or turned off). */
  publicPage(token: string): Promise<PublicPage | null>;
  /** Slots of `durationMinutes` (one of the page's) starting in `range`. */
  slots(page: PublicPage, durationMinutes: number, range: Interval): Promise<Date[]>;
  /** Books a slot; "taken" if it isn't offered (any more). */
  book(page: PublicPage, input: BookingRequest): Promise<{ token: string } | "taken">;
  bookingByToken(token: string): Promise<BookerView | null>;
  /** The booker cancels; null for no such link, "too-late" once it has begun or isn't active. */
  cancel(token: string): Promise<BookerView | "too-late" | null>;
  /**
   * The event is about to be deleted by its owner (in `tx`): a confirmed
   * booking it came from is cancelled and its booker emailed, when they
   * gave an email. (Deletions that don't come through here, a calendar
   * or the User going, cancel the booking by trigger without email.)
   */
  eventDeleting(tx: NodePgDatabase, eventId: string): Promise<void>;
}

export interface Window {
  /** 0 is Sunday, as `Date#getDay`. */
  day: number;
  /** `HH:MM`. */
  start: string;
  /** `HH:MM`, after `start`; `24:00` for midnight. */
  end: string;
}

export interface BookingPageInput {
  title: string;
  description: string;
  durations: number[];
  windows: Window[];
  timeZone: string;
  bufferBefore: number;
  bufferAfter: number;
  minimumNotice: number;
  horizonDays: number;
  /** Calendars whose busy time keeps slots off; none given: the default calendar. */
  calendarIds: string[] | null;
  /** Where bookings land; null: the default calendar. */
  calendarId: string | null;
  requiresApproval: boolean;
  enabled: boolean;
}

export interface BookingPage extends Omit<BookingPageInput, "calendarIds"> {
  id: string;
  calendarIds: string[];
  /** The public link. */
  url: string;
}

export type BookingStatus = "pending" | "confirmed" | "declined" | "cancelled";

export interface Booking {
  id: string;
  pageId: string;
  pageTitle: string;
  start: Date;
  end: Date;
  name: string;
  email: string | null;
  status: BookingStatus;
  eventId: string | null;
}

export interface PublicPage {
  id: string;
  token: string;
  ownerSub: string;
  title: string;
  description: string;
  durations: number[];
  timeZone: string;
  /** Slots start no earlier than this… */
  earliest: Date;
  /** …and before this. */
  latest: Date;
}

export interface BookingRequest {
  start: Date;
  durationMinutes: number;
  name: string;
  email: string | null;
  /** The booker's browser locale (null: unknown), for the emails' times. */
  locale: string | null;
}

export interface BookerView {
  title: string;
  start: Date;
  end: Date;
  timeZone: string;
  name: string;
  status: BookingStatus;
  /** Whether the booker may still cancel. */
  cancellable: boolean;
}

export const LIMITS = {
  title: 200,
  description: 5000,
  durations: 10,
  duration: { min: 5, max: 720 },
  windows: 50,
  buffer: 720,
  notice: 60 * 24 * 365,
  horizonDays: 365,
  calendars: 50,
  name: 200,
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$|^24:00$/;

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
}

function isInt(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

type Parsed<T> = { ok: true; value: T } | { ok: false };

/**
 * Reads a booking page from a JSON body. With `partial` (a PATCH) only the
 * fields given; otherwise `title`, `durations`, `windows` and `horizonDays`
 * are required and the rest default.
 */
export function parseBookingPage(body: unknown, partial: boolean): Parsed<Partial<BookingPageInput>> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false };
  const b = body as Record<string, unknown>;
  const out: Partial<BookingPageInput> = {};
  const has = (k: string) => b[k] !== undefined;
  if (!partial) for (const k of ["title", "durations", "windows", "horizonDays"]) if (!has(k)) return { ok: false };
  if (has("title")) {
    if (typeof b.title !== "string" || b.title.trim() === "" || b.title.length > LIMITS.title) return { ok: false };
    out.title = b.title.trim();
  }
  if (has("description")) {
    if (typeof b.description !== "string" || b.description.length > LIMITS.description) return { ok: false };
    out.description = b.description;
  }
  if (has("durations")) {
    const d = b.durations;
    if (!Array.isArray(d) || d.length === 0 || d.length > LIMITS.durations) return { ok: false };
    if (!d.every((m) => isInt(m, LIMITS.duration.min, LIMITS.duration.max))) return { ok: false };
    out.durations = [...new Set(d as number[])].sort((x, y) => x - y);
  }
  if (has("windows")) {
    const w = b.windows;
    if (!Array.isArray(w) || w.length > LIMITS.windows) return { ok: false };
    const windows: Window[] = [];
    for (const item of w) {
      if (typeof item !== "object" || item === null) return { ok: false };
      const { day, start, end } = item as Record<string, unknown>;
      if (!isInt(day, 0, 6) || typeof start !== "string" || typeof end !== "string") return { ok: false };
      if (!HHMM.test(start) || !HHMM.test(end) || start === "24:00" || minutesOf(end) <= minutesOf(start)) return { ok: false };
      windows.push({ day, start, end });
    }
    out.windows = windows.sort((x, y) => x.day - y.day || minutesOf(x.start) - minutesOf(y.start));
  }
  if (has("timeZone")) {
    const zone = canonicalTimeZone(b.timeZone);
    if (!zone) return { ok: false };
    out.timeZone = zone;
  }
  for (const [key, max] of [
    ["bufferBefore", LIMITS.buffer],
    ["bufferAfter", LIMITS.buffer],
    ["minimumNotice", LIMITS.notice],
  ] as const) {
    if (!has(key)) continue;
    if (!isInt(b[key], 0, max)) return { ok: false };
    out[key] = b[key];
  }
  if (has("horizonDays")) {
    if (!isInt(b.horizonDays, 1, LIMITS.horizonDays)) return { ok: false };
    out.horizonDays = b.horizonDays;
  }
  if (has("calendarIds")) {
    const ids = b.calendarIds;
    if (ids === null) out.calendarIds = null;
    else {
      if (!Array.isArray(ids) || ids.length > LIMITS.calendars || !ids.every((id) => typeof id === "string" && isUuid(id))) return { ok: false };
      out.calendarIds = [...new Set(ids as string[])];
    }
  }
  if (has("calendarId")) {
    if (b.calendarId !== null && (typeof b.calendarId !== "string" || !isUuid(b.calendarId))) return { ok: false };
    out.calendarId = b.calendarId as string | null;
  }
  for (const key of ["requiresApproval", "enabled"] as const) {
    if (!has(key)) continue;
    if (typeof b[key] !== "boolean") return { ok: false };
    out[key] = b[key];
  }
  return { ok: true, value: out };
}

/** How far apart offered starts are: the duration, at most every half hour. */
export function slotStep(durationMs: number): number {
  return Math.min(durationMs, 30 * 60_000);
}

/**
 * The starts of free slots of `durationMs` inside `windows` (on `timeZone`'s
 * wall clock), starting in `range`, no earlier than `earliest` and before
 * `latest`, whose time plus the buffers misses every `busy` block.
 * Wall-clock times a daylight-saving change skips are read as iCalendar
 * does (`instantAt`); slots are real durations.
 */
export function availableSlots(input: {
  windows: readonly Window[];
  timeZone: string;
  durationMs: number;
  bufferBeforeMs: number;
  bufferAfterMs: number;
  range: Interval;
  earliest: Date;
  latest: Date;
  busy: readonly Interval[];
}): Date[] {
  const { windows, timeZone, durationMs, range, busy } = input;
  const from = Math.max(range.start.getTime(), input.earliest.getTime());
  const to = Math.min(range.end.getTime(), input.latest.getTime());
  if (from >= to) return [];
  const step = slotStep(durationMs);
  const starts = new Set<number>();
  const firstDay = Math.floor(wallTime(new Date(from), timeZone) / DAY_MS) * DAY_MS;
  const lastDay = Math.floor(wallTime(new Date(to), timeZone) / DAY_MS) * DAY_MS;
  for (let day = firstDay; day <= lastDay; day += DAY_MS) {
    const weekday = new Date(day).getUTCDay();
    for (const w of windows) {
      if (w.day !== weekday) continue;
      const windowEnd = day + minutesOf(w.end) * 60_000;
      for (let wall = day + minutesOf(w.start) * 60_000; wall + durationMs <= windowEnd; wall += step) {
        const start = instantAt(wall, timeZone).getTime();
        if (start < from || start >= to) continue;
        const end = start + durationMs;
        const lo = start - input.bufferBeforeMs;
        const hi = end + input.bufferAfterMs;
        if (busy.every((b) => b.end.getTime() <= lo || b.start.getTime() >= hi)) starts.add(start);
      }
    }
  }
  return [...starts].sort((a, b) => a - b).map((t) => new Date(t));
}

/** A new link token: 256 random bits, base64url. */
function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Tokens look like this; anything else is not looked up. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

type PageRow = typeof bookingPages.$inferSelect;
type BookingRow = typeof bookings.$inferSelect;

function oneLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ").trim();
}

export function createBookingPages(db: NodePgDatabase, deps: { clock: Clock; calendars: Calendars; mail: Mail; appUrl: string }): BookingPages {
  const { clock, calendars, mail, appUrl } = deps;
  const pageUrl = (token: string) => `${appUrl}/book/${token}`;
  const bookingUrl = (token: string) => `${appUrl}/booking/${token}`;

  function toPage(row: PageRow): BookingPage {
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      durations: row.durations,
      windows: row.windows as Window[],
      timeZone: row.timeZone,
      bufferBefore: row.bufferBefore,
      bufferAfter: row.bufferAfter,
      minimumNotice: row.minimumNotice,
      horizonDays: row.horizonDays,
      calendarIds: row.calendarIds,
      calendarId: row.calendarId,
      requiresApproval: row.requiresApproval,
      enabled: row.enabled,
      url: pageUrl(row.token),
    };
  }

  function toBooking(row: BookingRow, pageTitle: string): Booking {
    return {
      id: row.id,
      pageId: row.pageId,
      pageTitle,
      start: row.startsAt,
      end: row.endsAt,
      name: row.name,
      email: row.email,
      status: row.status as BookingStatus,
      eventId: row.eventId,
    };
  }

  /** Whether the User may use these calendars: see the busy ones, edit the target. */
  async function calendarsAllowed(user: User, input: Partial<BookingPageInput>): Promise<boolean> {
    for (const id of input.calendarIds ?? []) if ((await calendars.access(user, id)) === null) return false;
    if (input.calendarId) {
      const role = await calendars.access(user, input.calendarId);
      if (role !== "owner" && role !== "editor") return false;
    }
    return true;
  }

  async function ownerOf(sub: string): Promise<User | null> {
    const [row] = await db.select().from(users).where(eq(users.sub, sub));
    return row ? { sub: row.sub, username: row.username, timeZone: row.timeZone ?? "UTC" } : null;
  }

  /** The calendar a page's bookings land in: its own if the owner may still edit it, else their default. */
  async function targetOf(owner: User, row: PageRow): Promise<string | null> {
    if (row.calendarId) {
      const role = await calendars.access(owner, row.calendarId);
      if (role === "owner" || role === "editor") return row.calendarId;
    }
    return (await calendars.defaultFor(owner))?.id ?? null;
  }

  /** The owner's busy time for a page over `range` (see the module comment). */
  async function busyFor(tx: NodePgDatabase, row: PageRow, range: Interval): Promise<Interval[]> {
    const owner = await ownerOf(row.ownerSub);
    if (!owner) return [{ start: range.start, end: range.end }];
    const ids = new Set<string>();
    for (const id of row.calendarIds) if ((await calendars.access(owner, id)) !== null) ids.add(id);
    const target = await targetOf(owner, row);
    if (target) ids.add(target);
    const defaultId = (await calendars.defaultFor(owner))?.id;
    const records = await eventRecords(tx, { calendarIds: [...ids], invitedSub: defaultId && ids.has(defaultId) ? owner.sub : undefined }, range);
    const pending = await tx
      .select({ start: bookings.startsAt, end: bookings.endsAt })
      .from(bookings)
      .innerJoin(bookingPages, eq(bookings.pageId, bookingPages.id))
      .where(and(eq(bookingPages.ownerSub, row.ownerSub), eq(bookings.status, "pending"), lt(bookings.startsAt, range.end), gt(bookings.endsAt, range.start)));
    return mergeIntervals([...busyBlocks(records, range, owner.timeZone), ...pending]);
  }

  function toPublic(row: PageRow): PublicPage {
    const now = clock.now().getTime();
    return {
      id: row.id,
      token: row.token,
      ownerSub: row.ownerSub,
      title: row.title,
      description: row.description,
      durations: row.durations,
      timeZone: row.timeZone,
      earliest: new Date(now + row.minimumNotice * 60_000),
      latest: new Date(now + row.horizonDays * DAY_MS),
    };
  }

  async function slotsOf(tx: NodePgDatabase, row: PageRow, durationMinutes: number, range: Interval): Promise<Date[]> {
    if (!row.durations.includes(durationMinutes)) return [];
    const page = toPublic(row);
    const durationMs = durationMinutes * 60_000;
    const bufferBeforeMs = row.bufferBefore * 60_000;
    const bufferAfterMs = row.bufferAfter * 60_000;
    const busyRange = { start: new Date(range.start.getTime() - bufferAfterMs - durationMs), end: new Date(range.end.getTime() + durationMs + bufferAfterMs + bufferBeforeMs) };
    return availableSlots({
      windows: row.windows as Window[],
      timeZone: row.timeZone,
      durationMs,
      bufferBeforeMs,
      bufferAfterMs,
      range,
      earliest: page.earliest,
      latest: page.latest,
      busy: await busyFor(tx, row, busyRange),
    });
  }

  async function lockOwner(tx: NodePgDatabase, sub: string) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`booking:${sub}`}))`);
  }

  /** Makes the booking's event on the page's calendar (in `tx`); its id. */
  async function makeEvent(tx: NodePgDatabase, row: PageRow, booking: BookingRow): Promise<string | null> {
    const owner = await ownerOf(row.ownerSub);
    if (!owner) return null;
    const calendarId = await targetOf(owner, row);
    if (!calendarId) return null;
    const now = clock.now();
    const lines = [t("booking.eventBookedThrough", { title: row.title })];
    if (booking.email) lines.push(t("booking.eventEmail", { email: booking.email }));
    const [event] = await tx
      .insert(events)
      .values({
        calendarId,
        title: t("booking.eventTitle", { name: booking.name, title: row.title }),
        startsAt: booking.startsAt,
        endsAt: booking.endsAt,
        timeZone: row.timeZone,
        endTimeZone: row.timeZone,
        description: lines.join("\n"),
        createdBy: owner.sub,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: events.id });
    return event!.id;
  }

  type MailKind = "confirmed" | "requested" | "approved" | "declined" | "cancelled" | "ownerCancelled";

  const SUBJECTS: Record<MailKind, MessageKey> = {
    confirmed: "bookingMail.confirmedSubject",
    requested: "bookingMail.requestedSubject",
    approved: "bookingMail.approvedSubject",
    declined: "bookingMail.declinedSubject",
    cancelled: "bookingMail.cancelledSubject",
    ownerCancelled: "bookingMail.cancelledSubject",
  };
  const OPENINGS: Record<MailKind, MessageKey> = {
    confirmed: "bookingMail.confirmed",
    requested: "bookingMail.requested",
    approved: "bookingMail.approved",
    declined: "bookingMail.declined",
    cancelled: "bookingMail.cancelled",
    ownerCancelled: "bookingMail.ownerCancelled",
  };

  /**
   * An email to the booker (none without their email), times in the
   * booker's locale from when they booked. `owner`: the page owner's
   * username, for "ownerCancelled".
   */
  function bookerMail(row: PageRow, booking: BookingRow, kind: MailKind, owner?: string): OutgoingMail[] {
    if (!booking.email) return [];
    const opening = t(OPENINGS[kind], { title: row.title, owner: owner ?? t("bookingMail.theHost") });
    const when = describeTime({ allDay: false, start: booking.startsAt, end: booking.endsAt, timeZone: row.timeZone, endTimeZone: row.timeZone }, formats(booking.locale));
    const lines = [opening, "", t("bookingMail.when", { when }), t("bookingMail.name", { name: booking.name })];
    if (kind === "confirmed" || kind === "requested" || kind === "approved") lines.push("", t("bookingMail.link"), bookingUrl(booking.token));
    return [{ to: booking.email, subject: t(SUBJECTS[kind], { title: oneLine(row.title) }), text: `${lines.join("\n")}\n` }];
  }

  /** A push to the page's owner, the time in their zone and locale. */
  async function tellOwner(tx: NodePgDatabase, row: PageRow, booking: BookingRow, kind: "booked" | "requested" | "cancelled") {
    const owner = await ownerOf(row.ownerSub);
    if (!owner) return;
    const [{ locale } = { locale: null }] = await tx.select({ locale: users.locale }).from(users).where(eq(users.sub, owner.sub));
    const time = formats(locale).dateTime(booking.startsAt, owner.timeZone);
    const titles = { booked: "booking.pushBooked", requested: "booking.pushRequested", cancelled: "booking.pushCancelled" } as const;
    const date = new Date(wallTime(booking.startsAt, owner.timeZone)).toISOString().slice(0, 10);
    const payload = {
      type: "booking",
      title: oneLine(t(titles[kind], { title: row.title })),
      body: t("booking.pushBody", { name: oneLine(booking.name), time }),
      url: `${appUrl}/?date=${date}`,
      tag: `booking:${booking.id}`,
    };
    await tx
      .insert(notificationJobs)
      .values({ sub: owner.sub, key: `booking:${booking.id}:${kind}`, dueAt: clock.now(), payload })
      .onConflictDoNothing();
  }

  async function ownPage(user: User, id: string): Promise<PageRow | null> {
    if (!isUuid(id)) return null;
    const [row] = await db.select().from(bookingPages).where(and(eq(bookingPages.id, id), eq(bookingPages.ownerSub, user.sub)));
    return row ?? null;
  }

  async function decide(user: User, bookingId: string, approve: boolean): Promise<Booking | "not-found" | "conflict"> {
    if (!isUuid(bookingId)) return "not-found";
    return db.transaction(async (tx) => {
      await lockOwner(tx, user.sub);
      const [found] = await tx
        .select({ booking: bookings, page: bookingPages })
        .from(bookings)
        .innerJoin(bookingPages, eq(bookings.pageId, bookingPages.id))
        .where(and(eq(bookings.id, bookingId), eq(bookingPages.ownerSub, user.sub)));
      if (!found) return "not-found";
      const { booking, page } = found;
      if (booking.status !== "pending") return "conflict";
      let eventId: string | null = null;
      if (approve) {
        eventId = await makeEvent(tx, page, booking);
        if (!eventId) return "conflict";
      }
      const [updated] = await tx
        .update(bookings)
        .set({ status: approve ? "confirmed" : "declined", eventId })
        .where(eq(bookings.id, booking.id))
        .returning();
      await mail.enqueue(tx, bookerMail(page, updated!, approve ? "approved" : "declined"));
      return toBooking(updated!, page.title);
    });
  }

  return {
    async list(user) {
      const rows = await db.select().from(bookingPages).where(eq(bookingPages.ownerSub, user.sub)).orderBy(asc(bookingPages.createdAt));
      return rows.map(toPage);
    },

    async get(user, id) {
      const row = await ownPage(user, id);
      return row ? toPage(row) : null;
    },

    async create(user, input) {
      if (!(await calendarsAllowed(user, input))) return "invalid";
      const defaultId = (await calendars.defaultFor(user))?.id;
      const [row] = await db
        .insert(bookingPages)
        .values({
          ownerSub: user.sub,
          token: newToken(),
          title: input.title,
          description: input.description,
          durations: input.durations,
          windows: input.windows,
          timeZone: input.timeZone,
          bufferBefore: input.bufferBefore,
          bufferAfter: input.bufferAfter,
          minimumNotice: input.minimumNotice,
          horizonDays: input.horizonDays,
          calendarIds: input.calendarIds ?? (defaultId ? [defaultId] : []),
          calendarId: input.calendarId,
          requiresApproval: input.requiresApproval,
          enabled: input.enabled,
          createdAt: clock.now(),
        })
        .returning();
      return toPage(row!);
    },

    async update(user, id, changes) {
      const row = await ownPage(user, id);
      if (!row) return "not-found";
      if (!(await calendarsAllowed(user, changes))) return "invalid";
      const { calendarIds, ...rest } = changes;
      const defaultId = calendarIds === null ? (await calendars.defaultFor(user))?.id : undefined;
      const [updated] = await db
        .update(bookingPages)
        .set({ ...rest, ...(calendarIds !== undefined ? { calendarIds: calendarIds ?? (defaultId ? [defaultId] : []) } : {}) })
        .where(eq(bookingPages.id, row.id))
        .returning();
      return toPage(updated!);
    },

    async remove(user, id) {
      const row = await ownPage(user, id);
      if (!row) return false;
      await db.delete(bookingPages).where(eq(bookingPages.id, row.id));
      return true;
    },

    async resetLink(user, id) {
      const row = await ownPage(user, id);
      if (!row) return null;
      const [updated] = await db.update(bookingPages).set({ token: newToken() }).where(eq(bookingPages.id, row.id)).returning();
      return toPage(updated!);
    },

    async bookings(user) {
      const rows = await db
        .select({ booking: bookings, title: bookingPages.title })
        .from(bookings)
        .innerJoin(bookingPages, eq(bookings.pageId, bookingPages.id))
        .where(and(eq(bookingPages.ownerSub, user.sub), inArray(bookings.status, ["pending", "confirmed"]), gt(bookings.endsAt, clock.now())))
        .orderBy(asc(bookings.startsAt), desc(bookings.createdAt));
      return rows.map((r) => toBooking(r.booking, r.title));
    },

    approve: (user, bookingId) => decide(user, bookingId, true),
    decline: (user, bookingId) => decide(user, bookingId, false),

    async publicPage(token) {
      if (!TOKEN.test(token)) return null;
      const [row] = await db.select().from(bookingPages).where(and(eq(bookingPages.token, token), eq(bookingPages.enabled, true)));
      return row ? toPublic(row) : null;
    },

    async slots(page, durationMinutes, range) {
      const [row] = await db.select().from(bookingPages).where(eq(bookingPages.id, page.id));
      return row ? slotsOf(db, row, durationMinutes, range) : [];
    },

    async book(page, input) {
      return db.transaction(async (tx) => {
        await lockOwner(tx, page.ownerSub);
        const [row] = await tx.select().from(bookingPages).where(and(eq(bookingPages.id, page.id), eq(bookingPages.enabled, true)));
        if (!row) return "taken";
        const durationMs = input.durationMinutes * 60_000;
        const range = { start: input.start, end: new Date(input.start.getTime() + 1) };
        const offered = await slotsOf(tx, row, input.durationMinutes, range);
        if (!offered.some((s) => s.getTime() === input.start.getTime())) return "taken";
        const [booking] = await tx
          .insert(bookings)
          .values({
            pageId: row.id,
            token: newToken(),
            startsAt: input.start,
            endsAt: new Date(input.start.getTime() + durationMs),
            name: input.name,
            email: mail.enabled ? input.email : null,
            locale: input.locale,
            status: row.requiresApproval ? "pending" : "confirmed",
            createdAt: clock.now(),
          })
          .returning();
        let made = booking!;
        if (!row.requiresApproval) {
          const eventId = await makeEvent(tx, row, made);
          if (!eventId) return "taken";
          made = (await tx.update(bookings).set({ eventId }).where(eq(bookings.id, made.id)).returning())[0]!;
        }
        await mail.enqueue(tx, bookerMail(row, made!, row.requiresApproval ? "requested" : "confirmed"));
        await tellOwner(tx, row, made!, row.requiresApproval ? "requested" : "booked");
        return { token: made!.token };
      });
    },

    async bookingByToken(token) {
      if (!TOKEN.test(token)) return null;
      const [found] = await db
        .select({ booking: bookings, page: bookingPages })
        .from(bookings)
        .innerJoin(bookingPages, eq(bookings.pageId, bookingPages.id))
        .where(eq(bookings.token, token));
      if (!found) return null;
      const { booking, page } = found;
      const status = booking.status as BookingStatus;
      return {
        title: page.title,
        start: booking.startsAt,
        end: booking.endsAt,
        timeZone: page.timeZone,
        name: booking.name,
        status,
        cancellable: (status === "pending" || status === "confirmed") && booking.startsAt > clock.now(),
      };
    },

    async eventDeleting(tx, eventId) {
      const [found] = await tx
        .select({ booking: bookings, page: bookingPages })
        .from(bookings)
        .innerJoin(bookingPages, eq(bookings.pageId, bookingPages.id))
        .where(and(eq(bookings.eventId, eventId), eq(bookings.status, "confirmed")))
        .for("update", { of: bookings });
      if (!found) return;
      // The BEFORE DELETE trigger would cancel it too; here the booker is told.
      const [updated] = await tx.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, found.booking.id)).returning();
      const owner = await ownerOf(found.page.ownerSub);
      await mail.enqueue(tx, bookerMail(found.page, updated!, "ownerCancelled", owner?.username));
    },

    async cancel(token) {
      if (!TOKEN.test(token)) return null;
      const result = await db.transaction(async (tx) => {
        const [found] = await tx
          .select({ booking: bookings, page: bookingPages })
          .from(bookings)
          .innerJoin(bookingPages, eq(bookings.pageId, bookingPages.id))
          .where(eq(bookings.token, token))
          .for("update", { of: bookings });
        if (!found) return null;
        const { booking, page } = found;
        if ((booking.status !== "pending" && booking.status !== "confirmed") || booking.startsAt <= clock.now()) return "too-late" as const;
        const [updated] = await tx.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, booking.id)).returning();
        if (booking.eventId) await tx.delete(events).where(eq(events.id, booking.eventId));
        await mail.enqueue(tx, bookerMail(page, updated!, "cancelled"));
        await tellOwner(tx, page, updated!, "cancelled");
        return "cancelled" as const;
      });
      if (result === null) return null;
      if (result === "too-late") return "too-late";
      return this.bookingByToken(token);
    },
  };
}

/** Reads the fields a booker sends; null if they're not usable. */
export function parseBookingRequest(
  form: Record<string, unknown>,
  durations: readonly number[],
  mailOn: boolean,
  locale: string | null = null,
): BookingRequest | "invalid-name" | "invalid-email" | null {
  const start = typeof form.start === "string" ? new Date(form.start) : null;
  const duration = Number(form.duration);
  if (!start || Number.isNaN(start.getTime()) || !durations.includes(duration)) return null;
  const name = typeof form.name === "string" ? oneLine(form.name) : "";
  if (name === "" || name.length > LIMITS.name) return "invalid-name";
  let email: string | null = null;
  if (mailOn && typeof form.email === "string" && form.email.trim() !== "") {
    email = normalizeEmail(form.email);
    if (!email) return "invalid-email";
  }
  return { start, durationMinutes: duration, name, email, locale };
}

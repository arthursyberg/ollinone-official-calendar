import { randomBytes } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Clock } from "./clock.ts";
import { calendars, eventEmailGuests, eventExceptions, events } from "./db/schema.ts";
import { fromJson, toMaster } from "./events.ts";
import { organizerOf, type EventLevel, type GuestPermissions, type GuestResponse } from "./guests.ts";
import type { Mail, OutgoingMail } from "./mail.ts";
import { expandOccurrences } from "./occurrences.ts";
import { parseRule } from "./recurrence.ts";
import type { Master, Stored } from "./series.ts";
import { formats, t, type Formats, type Locale, type MessageKey } from "./i18n.ts";
import { DAY_MS } from "./time.ts";

/**
 * Guests outside the Hub (#18): people invited by email, only when the
 * Admin has set up SMTP (`Mail.enabled`). Each gets a token link
 * (`/rsvp/<token>`, 256 random bits) that is their only credential: no
 * account, no sign-in. The link shows that one event and takes their
 * answer. They are emailed the invitation, every change that alters what
 * they would read (title, times, zones, repeat rule, single-occurrence
 * changes, location, description), the event's cancellation and their own
 * removal. Emails are queued inside the transaction of the change (see
 * `src/mail.ts`).
 *
 * `src/events.ts` calls the hooks (`changed`, `split`, `deleting`) from its
 * write transactions; `src/invitations.ts` invites and uninvites;
 * `src/rsvp.ts` serves the public link.
 */
export interface OutsideGuests {
  enabled: boolean;
  /** The outside guests a User at `level` may see (as `guestsFor` does for Hub guests). */
  listFor(tx: NodePgDatabase, eventId: string, level: EventLevel, permissions: GuestPermissions): Promise<EmailGuest[]>;
  /**
   * Invites `emails` (already normalized by `normalizeEmail`) and emails
   * each new one an invitation; addresses already invited stay as they
   * are. "too-many" past `MAX_EMAIL_GUESTS` for the event.
   */
  invite(tx: NodePgDatabase, eventId: string, emails: string[]): Promise<EmailGuest[] | "too-many">;
  /** Removes one and emails them that they're no longer invited; false if there's no such guest. */
  uninvite(tx: NodePgDatabase, eventId: string, guestId: string): Promise<boolean>;
  /** The event was edited from `before` to `after` (the same event): emails its outside guests if what they read changed. */
  changed(tx: NodePgDatabase, before: Stored, after: Stored): Promise<void>;
  /** A "this and following" split: the new series gets the same outside guests (new links, same answers), who are emailed it. */
  split(tx: NodePgDatabase, fromId: string, to: Stored): Promise<void>;
  /** The event is about to be deleted: emails its outside guests that it's cancelled. */
  deleting(tx: NodePgDatabase, stored: Stored): Promise<void>;
  /**
   * The User `sub` is being erased (after their shared calendars passed
   * on): the events of the calendars they still own go with them, so their
   * outside guests are emailed that they're cancelled.
   */
  ownerErasing(tx: NodePgDatabase, sub: string): Promise<void>;
  /** What the link `token` shows (times in `locale`, the guest's browser's), or null for no such link. */
  byToken(token: string, locale?: Locale): Promise<RsvpView | null>;
  /** The guest behind `token` answers; null for no such link. */
  answer(token: string, response: Exclude<GuestResponse, "needsAction">, locale?: Locale): Promise<RsvpView | null>;
}

/** An outside guest as event JSON lists them (`emailGuests`). */
export interface EmailGuest {
  id: string;
  email: string;
  response: GuestResponse;
}

/** An event in words, as an outside guest reads it (email and RSVP page). */
export interface EventSummary {
  title: string;
  organizer: string | null;
  /** When it (or, for a repeating event, its first occurrence) happens. */
  when: string;
  /** A repeating event's rule in words. */
  repeats: string | null;
  /** A repeating event's next few occurrences. */
  next: string[];
  location: string;
  description: string;
}

export interface RsvpView {
  email: string;
  response: GuestResponse;
  event: EventSummary;
}

/** The most outside guests one event may have. */
export const MAX_EMAIL_GUESTS = 100;

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

/** A typed email address, trimmed and lower-cased; null if it doesn't look like one. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

/** A new RSVP token: 256 random bits, base64url. */
function newToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Tokens look like this; anything else is not looked up. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function createOutsideGuests(db: NodePgDatabase, clock: Clock, mail: Mail, appUrl: string): OutsideGuests {
  const link = (token: string) => `${appUrl}/rsvp/${token}`;

  async function storedOf(tx: NodePgDatabase, eventId: string): Promise<{ stored: Stored; row: typeof events.$inferSelect } | null> {
    const [row] = await tx.select().from(events).where(eq(events.id, eventId));
    if (!row) return null;
    const exceptions = await tx.select().from(eventExceptions).where(eq(eventExceptions.eventId, eventId));
    return {
      row,
      stored: {
        master: toMaster(row),
        exceptions: exceptions.map((e) => ({ originalStart: e.originalStart, cancelled: e.cancelled, changes: fromJson(e.changes) })),
      },
    };
  }

  /** The event in words; `locale` is the reader's (null for email: Calendar doesn't know the guest's). */
  async function summary(tx: NodePgDatabase, stored: Stored, locale: Locale = null): Promise<EventSummary> {
    const organizer = await organizerOf(tx, stored.master.calendarId);
    return summarize(stored, organizer?.username ?? null, clock.now(), locale);
  }

  async function guestsOf(tx: NodePgDatabase, eventId: string) {
    return tx.select().from(eventEmailGuests).where(eq(eventEmailGuests.eventId, eventId)).orderBy(asc(eventEmailGuests.createdAt), asc(eventEmailGuests.email));
  }

  async function view(token: string, locale: Locale): Promise<RsvpView | null> {
    const [guest] = await db.select().from(eventEmailGuests).where(eq(eventEmailGuests.token, token));
    if (!guest) return null;
    const found = await storedOf(db, guest.eventId);
    if (!found) return null;
    return { email: guest.email, response: guest.response as GuestResponse, event: await summary(db, found.stored, locale) };
  }

  return {
    enabled: mail.enabled,

    async listFor(tx, eventId, level, permissions) {
      if (level === "busy" || (level === "guest" && !permissions.seeGuests)) return [];
      const rows = await guestsOf(tx, eventId);
      return rows.map((r) => ({ id: r.id, email: r.email, response: r.response as GuestResponse }));
    },

    async invite(tx, eventId, emails) {
      const existing = await guestsOf(tx, eventId);
      const known = new Set(existing.map((g) => g.email));
      const fresh = [...new Set(emails)].filter((e) => !known.has(e));
      if (existing.length + fresh.length > MAX_EMAIL_GUESTS) return "too-many";
      const found = await storedOf(tx, eventId);
      if (fresh.length > 0 && found) {
        const now = clock.now();
        const added = await tx
          .insert(eventEmailGuests)
          .values(fresh.map((email) => ({ eventId, email, token: newToken(), createdAt: now })))
          .returning();
        const about = await summary(tx, found.stored);
        await mail.enqueue(
          tx,
          added.map((g) => message(g.email, "invitation", about, link(g.token))),
        );
      }
      const wanted = new Set(emails);
      return (await guestsOf(tx, eventId)).filter((g) => wanted.has(g.email)).map((r) => ({ id: r.id, email: r.email, response: r.response as GuestResponse }));
    },

    async uninvite(tx, eventId, guestId) {
      if (!/^[0-9a-f-]{36}$/i.test(guestId)) return false;
      const [gone] = await tx
        .delete(eventEmailGuests)
        .where(and(eq(eventEmailGuests.eventId, eventId), eq(eventEmailGuests.id, guestId)))
        .returning();
      if (!gone) return false;
      const found = await storedOf(tx, eventId);
      if (found) await mail.enqueue(tx, [message(gone.email, "removed", await summary(tx, found.stored), null)]);
      return true;
    },

    async changed(tx, before, after) {
      if (fingerprint(before) === fingerprint(after)) return;
      const guests = await guestsOf(tx, after.master.id);
      if (guests.length === 0) return;
      const about = await summary(tx, after);
      await mail.enqueue(
        tx,
        guests.map((g) => message(g.email, "updated", about, link(g.token))),
      );
    },

    async split(tx, fromId, to) {
      const guests = await guestsOf(tx, fromId);
      if (guests.length === 0) return;
      const copies = await tx
        .insert(eventEmailGuests)
        .values(guests.map((g) => ({ eventId: to.master.id, email: g.email, response: g.response, token: newToken(), createdAt: g.createdAt })))
        .returning();
      const about = await summary(tx, to);
      await mail.enqueue(
        tx,
        copies.map((g) => message(g.email, "updated", about, link(g.token))),
      );
    },

    async deleting(tx, stored) {
      const guests = await guestsOf(tx, stored.master.id);
      if (guests.length === 0) return;
      const about = await summary(tx, stored);
      await mail.enqueue(
        tx,
        guests.map((g) => message(g.email, "cancelled", about, null)),
      );
    },

    async ownerErasing(tx, sub) {
      const doomed = await tx
        .selectDistinct({ id: events.id })
        .from(events)
        .innerJoin(calendars, eq(calendars.id, events.calendarId))
        .innerJoin(eventEmailGuests, eq(eventEmailGuests.eventId, events.id))
        .where(eq(calendars.ownerSub, sub));
      for (const { id } of doomed) {
        const found = await storedOf(tx, id);
        if (found) await this.deleting(tx, found.stored);
      }
    },

    async byToken(token, locale = null) {
      return TOKEN.test(token) ? view(token, locale) : null;
    },

    async answer(token, response, locale = null) {
      if (!TOKEN.test(token)) return null;
      await db.update(eventEmailGuests).set({ response }).where(eq(eventEmailGuests.token, token));
      return view(token, locale);
    },
  };
}

/** What an outside guest reads of an event; a change to any of it is worth an email. */
function fingerprint({ master, exceptions }: Stored): string {
  return JSON.stringify({
    title: master.title,
    allDay: master.allDay,
    start: master.start.getTime(),
    end: master.end.getTime(),
    timeZone: master.timeZone,
    endTimeZone: master.endTimeZone,
    location: master.location,
    description: master.description,
    rrule: master.rrule,
    exceptions: [...exceptions]
      .sort((a, b) => a.originalStart.getTime() - b.originalStart.getTime())
      .map((e) => [e.originalStart.getTime(), e.cancelled, e.changes]),
  });
}

export function titleOf(title: string): string {
  return title.trim() === "" ? t("common.untitledEvent") : title;
}

/** The event in words, for a reader in `locale`. Times are in the event's own zone (Calendar doesn't know the guest's). */
export function summarize(stored: Stored, organizer: string | null, now: Date, locale: Locale = null): EventSummary {
  const { master } = stored;
  const f = formats(locale);
  let next: string[] = [];
  if (master.rrule) {
    const range = { start: now, end: new Date(now.getTime() + 400 * DAY_MS), timeZone: master.timeZone };
    next = expandOccurrences([{ ...master, exceptions: stored.exceptions }], range)
      .slice(0, 5)
      .map((o) => describeTime(o, f));
  }
  return {
    title: titleOf(master.title),
    organizer,
    when: describeTime(master, f),
    repeats: master.rrule ? describeRule(master.rrule, master.timeZone, f) : null,
    next,
    location: master.location,
    description: master.description,
  };
}

/** "Monday, January 4, 2027, 10:00 – 11:00 (Europe/Prague)" (in `f`'s locale), or dates for an all-day event. */
export function describeTime(o: Pick<Master, "allDay" | "start" | "end" | "timeZone" | "endTimeZone">, f: Formats = formats(null)): string {
  if (o.allDay) {
    const last = new Date(o.end.getTime() - DAY_MS);
    const first = f.longDate(o.start, "UTC");
    return last.getTime() > o.start.getTime() ? t("time.allDayRange", { first, last: f.longDate(last, "UTC") }) : t("time.allDay", { date: first });
  }
  const startDate = f.longDate(o.start, o.timeZone);
  const endDate = f.longDate(o.end, o.endTimeZone);
  const start = f.time(o.start, o.timeZone);
  const end = f.time(o.end, o.endTimeZone);
  if (o.endTimeZone !== o.timeZone) {
    return t("time.rangeAcrossZones", { date: startDate, start, zone: o.timeZone, endDate, end, endZone: o.endTimeZone });
  }
  if (endDate !== startDate) return t("time.rangeAcrossDays", { date: startDate, start, endDate, end, zone: o.timeZone });
  return t("time.rangeInZone", { date: startDate, start, end, zone: o.timeZone });
}

const EVERY: Record<"DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY", [MessageKey, MessageKey]> = {
  DAILY: ["rule.daily", "rule.everyDays"],
  WEEKLY: ["rule.weekly", "rule.everyWeeks"],
  MONTHLY: ["rule.monthly", "rule.everyMonths"],
  YEARLY: ["rule.yearly", "rule.everyYears"],
};

/** A repeat rule in plain words ("Repeats every 2 weeks on Monday, 5 times"). */
export function describeRule(rrule: string, timeZone: string, f: Formats = formats(null)): string {
  const rule = parseRule(rrule);
  if (!rule) return t("rule.repeats");
  const [once, every] = EVERY[rule.freq];
  let text = rule.interval === 1 ? t(once) : t(every, { count: rule.interval });
  if (rule.byDay && rule.byDay.length > 0 && rule.byDay.every((d) => d.n === 0)) {
    text = t("rule.onDays", { rule: text, days: rule.byDay.map((d) => f.weekday(d.day)).join(", ") });
  }
  if (rule.count) text = t("rule.times", { rule: text, count: rule.count });
  if (rule.until) {
    const until = "date" in rule.until ? f.longDate(new Date(`${rule.until.date}T00:00:00Z`), "UTC") : f.longDate(rule.until.instant, timeZone);
    text = t("rule.until", { rule: text, date: until });
  }
  return text;
}

type Kind = "invitation" | "updated" | "cancelled" | "removed";

const SUBJECTS: Record<Kind, MessageKey> = {
  invitation: "guestMail.invitationSubject",
  updated: "guestMail.updatedSubject",
  cancelled: "guestMail.cancelledSubject",
  removed: "guestMail.removedSubject",
};

const OPENINGS: Record<Kind, MessageKey> = {
  invitation: "guestMail.invitation",
  updated: "guestMail.updated",
  cancelled: "guestMail.cancelled",
  removed: "guestMail.removed",
};

/** One email to an outside guest about `event`; `rsvp` is their link (none once they can't answer). */
export function message(to: string, kind: Kind, event: EventSummary, rsvp: string | null): OutgoingMail {
  const title = event.title.replace(/[\r\n]+/g, " ");
  const who = event.organizer ?? t("common.someone");
  const lines = [t(OPENINGS[kind], { who, title: event.title }), "", t("guestMail.when", { when: event.when })];
  if (event.repeats) lines.push(event.repeats);
  if (event.next.length > 0 && kind !== "cancelled" && kind !== "removed") lines.push(t("guestMail.next"), ...event.next.map((n) => `  - ${n}`));
  if (event.location) lines.push(t("guestMail.where", { where: event.location }));
  if (event.organizer) lines.push(t("guestMail.organizer", { organizer: event.organizer }));
  if (event.description && kind !== "cancelled" && kind !== "removed") lines.push("", event.description);
  if (rsvp) lines.push("", t("guestMail.answer"), rsvp);
  return { to, subject: t(SUBJECTS[kind], { title }), text: `${lines.join("\n")}\n` };
}

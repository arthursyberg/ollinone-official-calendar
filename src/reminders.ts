import { and, eq, inArray, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Calendars } from "./calendars.ts";
import { eventAccess, type Role } from "./calendars.ts";
import { calendarPreferences, eventExceptions, eventReminders } from "./db/schema.ts";
import type { Events } from "./events.ts";
import { expandOccurrences, type EventException, type EventRecord, type Occurrence, type OccurrenceFields } from "./occurrences.ts";
import { formats, t } from "./i18n.ts";
import type { User } from "./sessions.ts";
import { DAY_MS, formatDate, startOfDateIn, wallTime } from "./time.ts";

/**
 * Reminders: when a User is notified before an event.
 *
 * Reminders are each User's own, not the event's: everyone who can read an
 * event (owner, editor, viewer; never free/busy, never a private event a
 * viewer only sees as busy) may have their own. Each User has default
 * reminders per calendar (`calendar_preferences.default_reminders`),
 * which apply to every event in it they haven't set reminders on, their
 * own and others' alike. A guest (#14) who hasn't declined is reminded
 * too, by their own reminders or the defaults of their own default
 * calendar, where the invitation shows. Setting an event's reminders (an override, in
 * `event_reminders`, possibly empty: "none") replaces the defaults for that
 * event, and `null` goes back to them. A repeating event's reminders apply
 * to each occurrence (moved ones at their new time, cancelled ones never).
 * Minutes before the start; an all-day event starts at 00:00 of its first
 * date in the User's own zone.
 *
 * What other event operations carry over (`copyReminders`): a "this and
 * following" split copies every User's override to the new series (it is
 * still the same event to them); duplicating copies only the duplicating
 * User's override (the copy is theirs; others get their defaults); moving
 * to another calendar keeps overrides, and defaults become the new
 * calendar's. Undoing a delete recreates the event without overrides.
 */
export interface Reminders {
  /** The User's reminders for an event; null if they can't read it. */
  forEvent(user: User, eventId: string): Promise<EventReminders | null>;
  /** Sets the User's reminders for an event (`null`: back to the calendar's defaults). */
  setForEvent(user: User, eventId: string, minutes: number[] | null): Promise<EventReminders | null>;
  /** The User's default reminders for a calendar; null if they can't see it. */
  forCalendar(user: User, calendarId: string): Promise<number[] | null>;
  /** "forbidden" for a free/busy member, who never gets reminders. */
  setForCalendar(user: User, calendarId: string, minutes: number[]): Promise<number[] | null | "forbidden">;
}

export interface EventReminders {
  /** Minutes before the start, smallest first. */
  reminders: number[];
  /** Whether these are the calendar's defaults (no reminders set on the event). */
  useDefault: boolean;
}

/** The earliest a reminder may come: four weeks before. */
export const MAX_REMINDER_MINUTES = 4 * 7 * 24 * 60;
const MAX_REMINDERS = 5;

/** Reads a list of reminders (minutes before); undefined if malformed. Duplicates collapse, smallest first. */
export function parseReminderList(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_REMINDERS) return undefined;
  if (!value.every((m) => Number.isInteger(m) && m >= 0 && m <= MAX_REMINDER_MINUTES)) return undefined;
  return [...new Set(value as number[])].sort((a, b) => a - b);
}

export function createReminders(db: NodePgDatabase, calendars: Calendars, events: Events): Reminders {
  async function defaults(sub: string, calendarId: string): Promise<number[]> {
    const [row] = await db
      .select({ minutes: calendarPreferences.defaultReminders })
      .from(calendarPreferences)
      .where(and(eq(calendarPreferences.sub, sub), eq(calendarPreferences.calendarId, calendarId)));
    return row?.minutes ?? [];
  }

  const self: Reminders = {
    async forEvent(user, eventId) {
      const event = await events.get(user, eventId);
      if (!event) return null;
      const [override] = await db
        .select({ minutes: eventReminders.minutes })
        .from(eventReminders)
        .where(and(eq(eventReminders.eventId, event.id), eq(eventReminders.sub, user.sub)));
      if (override) return { reminders: override.minutes, useDefault: false };
      return { reminders: await defaults(user.sub, event.calendarId), useDefault: true };
    },

    async setForEvent(user, eventId, minutes) {
      const event = await events.get(user, eventId);
      if (!event) return null;
      const match = and(eq(eventReminders.eventId, event.id), eq(eventReminders.sub, user.sub));
      if (minutes === null) await db.delete(eventReminders).where(match);
      else {
        await db
          .insert(eventReminders)
          .values({ eventId: event.id, sub: user.sub, minutes })
          .onConflictDoUpdate({ target: [eventReminders.eventId, eventReminders.sub], set: { minutes } });
      }
      return self.forEvent(user, eventId);
    },

    async forCalendar(user, calendarId) {
      if (!(await calendars.access(user, calendarId))) return null;
      return defaults(user.sub, calendarId);
    },

    async setForCalendar(user, calendarId, minutes) {
      const role = await calendars.access(user, calendarId);
      if (!role) return null;
      if (role === "freebusy") return "forbidden";
      await db
        .insert(calendarPreferences)
        .values({ sub: user.sub, calendarId, defaultReminders: minutes })
        .onConflictDoUpdate({ target: [calendarPreferences.sub, calendarPreferences.calendarId], set: { defaultReminders: minutes } });
      return minutes;
    },
  };
  return self;
}

/**
 * Copies reminders set on one event to another (see `Reminders` for when):
 * every User's, or only `sub`'s.
 */
export async function copyReminders(tx: NodePgDatabase, fromEventId: string, toEventId: string, sub?: string): Promise<void> {
  await tx.execute(sql`
    insert into event_reminders (event_id, sub, minutes)
    select ${toEventId}, sub, minutes from event_reminders
    where event_id = ${fromEventId} ${sub === undefined ? sql`` : sql`and sub = ${sub}`}
    on conflict do nothing`);
}

/** A reminder that comes due: who gets it, when, and for which occurrence. */
export interface DueReminder {
  /** Names it uniquely, so it is queued once. */
  key: string;
  sub: string;
  dueAt: Date;
  minutes: number;
  occurrence: Occurrence;
  /** When the occurrence starts for this User (an all-day one: 00:00 of its date in their zone). */
  startsAt: Date;
  /** The User's zone. */
  timeZone: string;
  /** The User's locale (null: unknown), for the text's dates. */
  locale: string | null;
}

interface CandidateRow extends Record<string, unknown> {
  id: string;
  calendar_id: string;
  title: string;
  all_day: boolean;
  starts_at: Date | string;
  ends_at: Date | string;
  time_zone: string;
  end_time_zone: string;
  location: string;
  show_as: string;
  visibility: string;
  rrule: string | null;
  sub: string;
  role: string;
  user_zone: string | null;
  user_locale: string | null;
  minutes: number[] | string;
}

/**
 * Every reminder due in `(from, to]`: for each User who may read an event
 * and has reminders on it (their own, or their defaults for its calendar),
 * each occurrence whose start less a reminder falls in the window.
 */
export async function dueReminders(db: NodePgDatabase, from: Date, to: Date): Promise<DueReminder[]> {
  const lead = MAX_REMINDER_MINUTES * 60_000;
  const { rows } = await db.execute<CandidateRow>(sql`
    with members as (
      select id as calendar_id, owner_sub as sub, 'owner' as role from calendars where owner_sub is not null
      union all
      select calendar_id, sub, role from calendar_shares where role <> 'freebusy'
    ),
    -- Who may be reminded of each event, and whose defaults apply: the
    -- calendar's members, and guests who haven't declined (unless they're
    -- members too), with the defaults of their own default calendar, where
    -- the invitation shows.
    readers as (
      select e.id as event_id, m.sub, m.role, e.calendar_id as defaults_from
      from events e join members m on m.calendar_id = e.calendar_id
      union all
      select g.event_id, g.sub, 'guest', (select c.id from calendars c where c.owner_sub = g.sub and c.is_default)
      from event_guests g join events e on e.id = g.event_id
      where g.response <> 'declined' and not g.hidden
        and not exists (select 1 from members m where m.calendar_id = e.calendar_id and m.sub = g.sub)
    )
    select e.id, e.calendar_id, e.title, e.all_day, e.starts_at, e.ends_at, e.time_zone, e.end_time_zone,
           e.location, e.show_as, e.visibility, e.rrule, m.sub, m.role, u.time_zone as user_zone, u.locale as user_locale,
           coalesce(r.minutes, p.default_reminders) as minutes
    from events e
    join readers m on m.event_id = e.id
    join users u on u.sub = m.sub
    left join event_reminders r on r.event_id = e.id and r.sub = m.sub
    left join calendar_preferences p on p.calendar_id = m.defaults_from and p.sub = m.sub
    where cardinality(coalesce(r.minutes, p.default_reminders, '{}'::integer[])) > 0
      and (e.rrule is not null
        or (e.starts_at > ${new Date(from.getTime() - DAY_MS)} and e.starts_at <= ${new Date(to.getTime() + lead + DAY_MS)}))`);
  if (rows.length === 0) return [];

  const repeating = [...new Set(rows.filter((r) => r.rrule).map((r) => r.id))];
  const exceptions = new Map<string, EventException[]>();
  if (repeating.length > 0) {
    for (const row of await db.select().from(eventExceptions).where(inArray(eventExceptions.eventId, repeating))) {
      const list = exceptions.get(row.eventId) ?? [];
      list.push({ originalStart: row.originalStart, cancelled: row.cancelled, changes: fromJson(row.changes) });
      exceptions.set(row.eventId, list);
    }
  }

  // Expand once per zone Users see in (all-day dates depend on it).
  const byZone = new Map<string, Map<string, EventRecord>>();
  for (const row of rows) {
    const zone = row.user_zone ?? "UTC";
    const zoneEvents = byZone.get(zone) ?? new Map<string, EventRecord>();
    byZone.set(zone, zoneEvents);
    zoneEvents.set(row.id, {
      id: row.id,
      calendarId: row.calendar_id,
      title: row.title,
      allDay: row.all_day,
      start: new Date(row.starts_at),
      end: new Date(row.ends_at),
      timeZone: row.time_zone,
      endTimeZone: row.end_time_zone,
      location: row.location,
      showAs: row.show_as as EventRecord["showAs"],
      visibility: row.visibility as EventRecord["visibility"],
      rrule: row.rrule,
      kind: "event", // reminders don't depend on it
      exceptions: exceptions.get(row.id) ?? [],
    });
  }
  const occurrences = new Map<string, Map<string, Occurrence[]>>();
  for (const [zone, zoneEvents] of byZone) {
    const perEvent = new Map<string, Occurrence[]>();
    for (const o of expandOccurrences([...zoneEvents.values()], { start: from, end: new Date(to.getTime() + lead + 1), timeZone: zone })) {
      perEvent.set(o.eventId, [...(perEvent.get(o.eventId) ?? []), o]);
    }
    occurrences.set(zone, perEvent);
  }

  const due: DueReminder[] = [];
  for (const row of rows) {
    const zone = row.user_zone ?? "UTC";
    for (const occurrence of occurrences.get(zone)?.get(row.id) ?? []) {
      // A private occurrence a viewer sees only as busy gets no reminder; a guest sees the event in full.
      if (row.role !== "guest" && eventAccess(row.role as Role, occurrence.visibility) === "busy") continue;
      const startsAt = occurrence.allDay ? startOfDateIn(occurrence.start, zone) : occurrence.start;
      for (const minutes of intArray(row.minutes)) {
        const dueAt = new Date(startsAt.getTime() - minutes * 60_000);
        if (dueAt <= from || dueAt > to) continue;
        const named = (occurrence.originalStart ?? occurrence.start).toISOString();
        due.push({ key: `reminder:${row.id}:${named}:${row.sub}:${minutes}`, sub: row.sub, dueAt, minutes, occurrence, startsAt, timeZone: zone, locale: row.user_locale });
      }
    }
  }
  return due;
}

/** What a reminder's notification says (Web Push payload and in-page alert). */
export function reminderMessage(due: DueReminder, appUrl: string) {
  const o = due.occurrence;
  const day = formatDate(new Date(wallTime(due.startsAt, due.timeZone)));
  const f = formats(due.locale);
  const zone = due.timeZone;
  const when = o.allDay
    ? t("time.allDayShort", { date: f.shortDate(due.startsAt, zone) })
    : t("time.range", { date: f.shortDate(o.start, zone), start: f.time(o.start, zone), end: f.time(o.end, zone) });
  return {
    type: "reminder",
    title: o.title || t("common.untitled"),
    body: o.location ? t("time.withPlace", { when, where: o.location }) : when,
    url: `${appUrl}/?view=day&date=${day}`,
    tag: due.key,
    eventId: o.eventId,
    ...(o.originalStart ? { occurrence: o.originalStart.toISOString() } : {}),
    start: due.startsAt.toISOString(),
    // For a page to say when in its own words (`body` is for the push).
    end: (o.allDay ? startOfDateIn(o.end, due.timeZone) : o.end).toISOString(),
    allDay: o.allDay,
    location: o.location,
    minutes: due.minutes,
  };
}

/** An `integer[]` from a raw query: an array, or Postgres' text form `{10,30}`. */
function intArray(value: number[] | string): number[] {
  if (Array.isArray(value)) return value.map(Number);
  return value.replace(/[{}]/g, "").split(",").filter(Boolean).map(Number);
}

function fromJson(json: unknown): Partial<OccurrenceFields> {
  const { start, end, ...rest } = (json ?? {}) as Record<string, unknown>;
  return {
    ...(rest as Partial<OccurrenceFields>),
    ...(typeof start === "string" ? { start: new Date(start) } : {}),
    ...(typeof end === "string" ? { end: new Date(end) } : {}),
  };
}

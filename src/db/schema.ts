// Drizzle table definitions. After changing them, run `npm run db:generate`
// to write a new migration into drizzle/, and raise `dataVersion` in
// apps/calendar/ollinone.yaml if the data's shape changed.
import { sql } from "drizzle-orm";
import { boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/** Hub Users who have opened Calendar, keyed by the Hub's `sub` (never the username). */
export const users = pgTable("users", {
  sub: text("sub").primaryKey(),
  /** The Hub username, refreshed at every sign-in. */
  username: text("username").notNull(),
  /**
   * The IANA zone the User sees everything in. Set from the Admin's
   * `DEFAULT_TIMEZONE` when the User first signs in (null only for Users
   * from before time zones, filled at their next sign-in).
   */
  timeZone: text("time_zone"),
  /** The `Accept-Language` locale of the browser the User last signed in with (pushes' dates); null: unknown. */
  locale: text("locale"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

/**
 * Server-side sessions. The browser holds only an opaque cookie; `id` is
 * its SHA-256, so a database dump doesn't hand out live sessions.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    sub: text("sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
    /** The newest refresh token from the Hub; older ones are burnt by rotation. */
    refreshToken: text("refresh_token").notNull(),
    /** The latest ID token, sent as `id_token_hint` at sign-out. */
    idToken: text("id_token").notNull(),
    /** When the Hub's access token runs out; the session is renewed after this. */
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /**
     * When the Hub last accepted this session's refresh token (sign-in or
     * renewal).
     */
    hubCheckedAt: timestamp("hub_checked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_sub_idx").on(t.sub)],
);

/**
 * Sign-ins in flight, between sending the browser to the Hub and its
 * return. `state` is also kept in a cookie, binding the sign-in to the
 * browser that started it.
 */
export const signIns = pgTable("sign_ins", {
  state: text("state").primaryKey(),
  codeVerifier: text("code_verifier").notNull(),
  nonce: text("nonce").notNull(),
  /** The Calendar path to return to afterwards. */
  returnTo: text("return_to").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

/**
 * Calendars. Each belongs to one User (its owner), who may share it with
 * others (`calendar_shares`). One calendar per owner is the default, where
 * new events land. A calendar whose owner was erased while it was shared
 * passes to its longest-standing editor, or with none has no owner
 * (`owner_sub` null) and stays read-only for the rest.
 */
export const calendars = pgTable(
  "calendars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerSub: text("owner_sub").references(() => users.sub, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** `#rrggbb`. */
    color: text("color").notNull(),
    description: text("description").notNull().default(""),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("calendars_owner_idx").on(t.ownerSub),
    uniqueIndex("calendars_one_default_idx").on(t.ownerSub).where(sql`${t.isDefault}`),
  ],
);

/**
 * How one User sees one calendar: its place in their sidebar and whether
 * it's hidden from their views. Per User, not per calendar, so each person
 * a calendar is shared with keeps their own. No row means "not hidden,
 * after the calendars that have a position, oldest first".
 */
export const calendarPreferences = pgTable(
  "calendar_preferences",
  {
    sub: text("sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
    calendarId: uuid("calendar_id")
      .notNull()
      .references(() => calendars.id, { onDelete: "cascade" }),
    position: integer("position"),
    hidden: boolean("hidden").notNull().default(false),
    /** The User's own color for a calendar shared with them (`#rrggbb`); null means the calendar's. */
    color: text("color"),
  },
  (t) => [primaryKey({ columns: [t.sub, t.calendarId] }), index("calendar_preferences_calendar_idx").on(t.calendarId)],
);

/**
 * Who else a calendar is shared with, and as what: `editor` (manages its
 * events), `viewer` (sees them; private ones only as busy) or `freebusy`
 * (sees busy blocks only). The owner is never listed here.
 */
export const calendarShares = pgTable(
  "calendar_shares",
  {
    calendarId: uuid("calendar_id")
      .notNull()
      .references(() => calendars.id, { onDelete: "cascade" }),
    sub: text("sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.calendarId, t.sub] }), index("calendar_shares_sub_idx").on(t.sub)],
);

/**
 * Events. Times are instants; `timeZone` is the IANA zone the event was
 * written in, which recurrence and display need.
 */
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    calendarId: uuid("calendar_id")
      .notNull()
      .references(() => calendars.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    timeZone: text("time_zone").notNull(),
    /** The IANA zone the end was written in (a flight lands in another zone); usually `timeZone`. */
    endTimeZone: text("end_time_zone").notNull(),
    /**
     * An all-day event spans whole dates wherever it is viewed: `starts_at`
     * and `ends_at` hold its first date and the date after its last at
     * 00:00 UTC.
     */
    allDay: boolean("all_day").notNull().default(false),
    location: text("location").notNull().default(""),
    description: text("description").notNull().default(""),
    /** `busy` or `free`: whether the event blocks time in free/busy. */
    showAs: text("show_as").notNull().default("busy"),
    /** `default`, `public` or `private`. */
    visibility: text("visibility").notNull().default("default"),
    /**
     * For a repeating event, its iCalendar RRULE without `RRULE:` (such as
     * `FREQ=WEEKLY;BYDAY=MO,WE`), expanded from the start in `time_zone`'s
     * wall clock (see `src/recurrence.ts`). Null for a one-off event.
     */
    rrule: text("rrule"),
    /** What the event's guests may do (see `event_guests`): see who else is invited, invite others, change the event. */
    guestsSeeGuests: boolean("guests_see_guests").notNull().default(true),
    guestsInvite: boolean("guests_invite").notNull().default(true),
    guestsModify: boolean("guests_modify").notNull().default(false),
    /**
     * `event`, `outOfOffice` or `focusTime` (#21, see `src/away.ts`): the
     * last two are the calendar owner's own, always busy, without guests.
     */
    kind: text("kind").notNull().default("event"),
    /** Out of office: the message invitations during it are declined with. */
    declineMessage: text("decline_message").notNull().default(""),
    /** Who created it; null once that User is erased ("deleted user"). */
    createdBy: text("created_by").references(() => users.sub, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("events_calendar_starts_idx").on(t.calendarId, t.startsAt)],
);

/**
 * Exceptions to a repeating event, each naming one occurrence by its
 * original start (as the rule generates it; 00:00 UTC of the date for an
 * all-day event): either cancelled (an iCalendar EXDATE) or changed (an
 * override: `changes` holds only the fields that differ from the series,
 * times as ISO strings).
 */
export const eventExceptions = pgTable(
  "event_exceptions",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    originalStart: timestamp("original_start", { withTimezone: true }).notNull(),
    cancelled: boolean("cancelled").notNull().default(false),
    changes: jsonb("changes").notNull().default({}),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.originalStart] })],
);

/**
 * Users invited to an event (its guests). The organizer is the owner of the
 * event's calendar; its owner and editors manage the guests. `response` is
 * `needsAction` (unanswered), `accepted`, `declined` or `tentative` (maybe),
 * for the whole series of a repeating event. A guest may propose a new time
 * (`proposed_start`/`proposed_end`; for a repeating event for the
 * occurrence `proposed_for` names by its original start), which the
 * organizer accepts or declines. `hidden`: a declined invitation the guest
 * removed from their views. Erased with the event or the guest (User
 * Deletion removes them from guest lists).
 */
export const eventGuests = pgTable(
  "event_guests",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    sub: text("sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
    response: text("response").notNull().default("needsAction"),
    hidden: boolean("hidden").notNull().default(false),
    /** The message an answer came with: an out-of-office decline's (#21); null for none. */
    message: text("message"),
    proposedStart: timestamp("proposed_start", { withTimezone: true }),
    proposedEnd: timestamp("proposed_end", { withTimezone: true }),
    proposedFor: timestamp("proposed_for", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.sub] }), index("event_guests_sub_idx").on(t.sub)],
);

/**
 * How a User likes their views laid out. No row means the defaults (see
 * `src/settings.ts`). `weekStart` and `workingDays` count days as
 * JavaScript does: 0 is Sunday. Working hours are minutes since midnight,
 * `workEnd` up to 1440 (midnight).
 */
export const viewSettings = pgTable("view_settings", {
  sub: text("sub")
    .primaryKey()
    .references(() => users.sub, { onDelete: "cascade" }),
  weekStart: integer("week_start").notNull(),
  showWeekends: boolean("show_weekends").notNull(),
  workStart: integer("work_start").notNull(),
  workEnd: integer("work_end").notNull(),
  workingDays: integer("working_days").array().notNull(),
  /** An IANA zone shown alongside the grid, or null for none. */
  secondTimeZone: text("second_time_zone"),
  /** How many days the custom view shows. */
  customDays: integer("custom_days").notNull(),
  /** Whether other Users see this User's free/busy in Find a time (on unless they opt out). */
  shareFreeBusy: boolean("share_free_busy").notNull().default(true),
});

/**
 * A User's tasks. `dueDate` (`YYYY-MM-DD`) and `dueTime` (minutes since
 * midnight, only with a date) are wall-clock values that float with the
 * User, like a to-do list's: 9:00 is 9:00 wherever the User is. Completed
 * tasks keep `completedAt`. Erased with the User by cascade.
 */
export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerSub: text("owner_sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
    title: text("title").notNull(),
    notes: text("notes").notNull().default(""),
    dueDate: date("due_date", { mode: "string" }),
    dueTime: integer("due_time"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("tasks_owner_due_idx").on(t.ownerSub, t.dueDate)],
);


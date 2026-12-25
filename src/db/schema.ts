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
     * renewal). Pushes go out only to Users the Hub still accepts: a User
     * whose newest session is a day old gets a background renewal
     * (`src/notifications.ts`).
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
    /** The User's default reminders for events in this calendar, minutes before the start. */
    defaultReminders: integer("default_reminders").array().notNull().default(sql`'{}'::integer[]`),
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
    /** Focus time: hold back the owner's pushes while it lasts. */
    silenceNotifications: boolean("silence_notifications").notNull().default(false),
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
 * Guests outside the Hub, invited by email (#18; only when the Admin set
 * up SMTP). They answer through `/rsvp/<token>`: the token (256 random
 * bits, base64url) is their only credential and reveals only this event.
 * Kept in plain text so every change email can carry the link again.
 * Emails are stored lower-cased; one row per address per event.
 */
export const eventEmailGuests = pgTable(
  "event_email_guests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    token: text("token").notNull(),
    response: text("response").notNull().default("needsAction"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("event_email_guests_token_idx").on(t.token), uniqueIndex("event_email_guests_event_email_idx").on(t.eventId, t.email)],
);

/**
 * Email waiting to go out (the mail worker in `src/mail.ts` claims rows
 * with `FOR UPDATE SKIP LOCKED`, sends, and deletes them; a failure waits
 * until `next_attempt_at` and counts `attempts`). Written in the same
 * transaction as the change it tells of, so a rolled-back change sends
 * nothing.
 */
export const mailOutbox = pgTable(
  "mail_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    text: text("text").notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("mail_outbox_next_attempt_idx").on(t.nextAttemptAt)],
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

/**
 * The browsers that get a User's notifications: Web Push subscriptions
 * (`PushSubscription.toJSON()`). `endpoint` is the push service's address
 * for that browser, unique: a browser that subscribes again for another
 * User moves to them. Erased with the User by cascade, and removed when
 * the Hub refuses the User (`invalid_grant`) or the push service says the
 * subscription is gone (404/410).
 */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sub: text("sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    /** The browser's P-256 public key, base64url. */
    p256dh: text("p256dh").notNull(),
    /** The browser's 16-byte authentication secret, base64url. */
    auth: text("auth").notNull(),
    /** What the User calls it ("Firefox on Linux"). */
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** When a push last reached it. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("push_devices_endpoint_idx").on(t.endpoint), index("push_devices_sub_idx").on(t.sub)],
);

/**
 * A User's own reminders for one event (a whole series), overriding their
 * default reminders for its calendar (`calendar_preferences.default_reminders`).
 * No row means the defaults; an empty array means none. Minutes before
 * each occurrence's start.
 */
export const eventReminders = pgTable(
  "event_reminders",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    sub: text("sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
    minutes: integer("minutes").array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.sub] }), index("event_reminders_sub_idx").on(t.sub)],
);

/**
 * Notifications waiting to go out (reminders now; invitations later).
 * Claimed with `FOR UPDATE SKIP LOCKED`, so any number of Calendar
 * processes can deliver; deleted once delivered. `key` names what the job
 * is for, so the same reminder is never queued twice.
 */
export const notificationJobs = pgTable(
  "notification_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sub: text("sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
    key: text("key").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    /** What the notification says: `{ title, body, url, tag }`. */
    payload: jsonb("payload").notNull(),
    attempts: integer("attempts").notNull().default(0),
  },
  (t) => [uniqueIndex("notification_jobs_key_idx").on(t.key), index("notification_jobs_due_idx").on(t.dueAt)],
);

/**
 * One row (`id` 1): how far the reminder sweep has got. Locked by the
 * process that sweeps, so only one does at a time.
 */
export const reminderSweep = pgTable("reminder_sweep", {
  id: integer("id").primaryKey(),
  sweptUntil: timestamp("swept_until", { withTimezone: true }).notNull(),
});

/**
 * Booking pages (#19): a User's public page where anyone with the link
 * books a free slot. `token` (256 random bits, base64url) is the link;
 * resetting it shuts out a leaked one. `windows` are weekly availability
 * windows `[{day, start, end}]` (day as `Date#getDay`, times `HH:MM` on
 * `time_zone`'s wall clock). Busy time comes from `calendar_ids` (checked
 * against the owner's access at every lookup) and the calendar bookings
 * land in, `calendar_id` (null once deleted: the default calendar then).
 * Durations, buffers and notice are minutes. Erased with the User.
 */
export const bookingPages = pgTable(
  "booking_pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerSub: text("owner_sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
    token: text("token").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    durations: integer("durations").array().notNull(),
    windows: jsonb("windows").notNull(),
    timeZone: text("time_zone").notNull(),
    bufferBefore: integer("buffer_before").notNull().default(0),
    bufferAfter: integer("buffer_after").notNull().default(0),
    minimumNotice: integer("minimum_notice").notNull().default(0),
    horizonDays: integer("horizon_days").notNull(),
    calendarIds: uuid("calendar_ids").array().notNull(),
    calendarId: uuid("calendar_id").references(() => calendars.id, { onDelete: "set null" }),
    requiresApproval: boolean("requires_approval").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("booking_pages_token_idx").on(t.token), index("booking_pages_owner_idx").on(t.ownerSub)],
);

/**
 * Bookings made through a booking page. `status`: `pending` (waiting for
 * the owner's approval), `confirmed` (it has an event, `event_id`),
 * `declined` (by the owner) or `cancelled` (by the booker, or by the owner
 * deleting its event: `event_id` goes null). `token` (256 random bits) is
 * the booker's link to see and cancel it. `email` only when mail is set up.
 * Erased with the page.
 */
export const bookings = pgTable(
  "bookings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => bookingPages.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    name: text("name").notNull(),
    email: text("email"),
    /** The booker's `Accept-Language` locale when they booked, for later emails; null: unknown. */
    locale: text("locale"),
    status: text("status").notNull(),
    eventId: uuid("event_id").references(() => events.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("bookings_token_idx").on(t.token),
    index("bookings_page_starts_idx").on(t.pageId, t.startsAt),
    index("bookings_event_idx").on(t.eventId),
  ],
);

/**
 * Which kinds of notification a User gets (#17); no row means all of
 * them. See `src/notification-preferences.ts`.
 */
export const notificationPreferences = pgTable("notification_preferences", {
  sub: text("sub")
    .primaryKey()
    .references(() => users.sub, { onDelete: "cascade" }),
  reminders: boolean("reminders").notNull().default(true),
  invitations: boolean("invitations").notNull().default(true),
  changes: boolean("changes").notNull().default(true),
  answers: boolean("answers").notNull().default(true),
});

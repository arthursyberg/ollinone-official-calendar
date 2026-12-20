// Drizzle table definitions. After changing them, run `npm run db:generate`
// to write a new migration into drizzle/, and raise `dataVersion` in
// apps/calendar/ollinone.yaml if the data's shape changed.
import { sql } from "drizzle-orm";
import { boolean, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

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
 * Calendars. For now each belongs to one User; sharing comes later. One
 * calendar per owner is the default, where new events land.
 */
export const calendars = pgTable(
  "calendars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerSub: text("owner_sub")
      .notNull()
      .references(() => users.sub, { onDelete: "cascade" }),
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
  },
  (t) => [primaryKey({ columns: [t.sub, t.calendarId] }), index("calendar_preferences_calendar_idx").on(t.calendarId)],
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
    /** Who created it; null once that User is erased ("deleted user"). */
    createdBy: text("created_by").references(() => users.sub, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("events_calendar_starts_idx").on(t.calendarId, t.startsAt)],
);

// Drizzle table definitions. After changing them, run `npm run db:generate`
// to write a new migration into drizzle/, and raise `dataVersion` in
// apps/calendar/ollinone.yaml if the data's shape changed.
import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** Hub Users who have opened Calendar, keyed by the Hub's `sub` (never the username). */
export const users = pgTable("users", {
  sub: text("sub").primaryKey(),
  /** The Hub username, refreshed at every sign-in. */
  username: text("username").notNull(),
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

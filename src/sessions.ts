import { createHash, randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { passOnSharedCalendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { pushDevices, sessions, users } from "./db/schema.ts";
import type { HubSignIn, HubTokens } from "./hub-sign-in.ts";

/**
 * Server-side sessions tied to the User's Hub tokens.
 *
 * The browser holds an opaque cookie; the session keeps the User's `sub`,
 * the newest refresh token and the latest ID token. Once the Hub's access
 * token has run out, the session is renewed before the request is served,
 * under a row lock so only one renewal per session runs at a time (the
 * Hub rotates refresh tokens, so two renewals with the same token would
 * burn it). `invalid_grant` ends the session: that is how a Restricted,
 * deleted or signed-out-everywhere User is shut out. Any other failure
 * keeps the session for the next try.
 */
export interface Sessions {
  /**
   * Starts a session for a User who just signed in; returns the cookie
   * value. `locale` (their browser's, null: unknown) becomes the User's for
   * dates in pushes; an unknown one keeps what was there.
   */
  create(tokens: HubTokens, locale?: string | null): Promise<string>;
  /** The User behind a session cookie, renewing with the Hub if needed. */
  currentUser(cookie: string | undefined): Promise<CurrentUser>;
  /**
   * Sign-out: ends every session of the cookie's User, in every browser
   * (their next request needs sign-in, and with no session left no more
   * pushes go to their devices). Answers this session's latest ID token,
   * for the Hub's end-session; null for no or an unknown session.
   */
  endEverywhere(cookie: string | undefined): Promise<string | null>;
  /**
   * Erases the User (User Deletion), in one transaction: their People record,
   * every session, settings, tasks, and their unshared calendars with all
   * events. Calendars they shared pass on (`passOnSharedCalendars`). Events
   * they created in others' calendars stay, with `created_by` null ("deleted
   * user"). Erasing an unknown or already-erased User does nothing.
   */
  eraseUser(sub: string): Promise<void>;
}

export type CurrentUser =
  | { status: "signed-in"; user: User }
  | { status: "sign-in-required" }
  /** The session needs renewing and the Hub didn't answer properly; it stands. */
  | { status: "hub-unavailable" };

export interface User {
  sub: string;
  username: string;
  /** The IANA zone the User sees everything in. */
  timeZone: string;
}

/**
 * `defaultTimeZone`: where new Users start (the Admin's `DEFAULT_TIMEZONE`).
 * `erasing` runs inside `eraseUser`'s transaction once shared calendars
 * have passed on, before the rest goes (e.g. to email the outside guests
 * of the events about to be deleted).
 */
export function createSessions(
  db: NodePgDatabase,
  clock: Clock,
  hub: HubSignIn,
  defaultTimeZone: string,
  erasing?: (tx: NodePgDatabase, sub: string) => Promise<void>,
): Sessions {
  return {
    async create(tokens, locale = null) {
      const now = clock.now();
      const cookie = randomBytes(32).toString("base64url");
      await db.transaction(async (tx) => {
        await tx
          .insert(users)
          .values({ sub: tokens.sub, username: tokens.username, timeZone: defaultTimeZone, locale, createdAt: now })
          .onConflictDoUpdate({
            target: users.sub,
            // A User from before time zones gets the default now; anyone
            // else keeps theirs.
            set: {
              username: tokens.username,
              timeZone: sql`coalesce(${users.timeZone}, ${defaultTimeZone})`,
              locale: sql`coalesce(${locale}, ${users.locale})`,
            },
          });
        await tx.insert(sessions).values({
          id: sessionId(cookie),
          sub: tokens.sub,
          refreshToken: tokens.refreshToken,
          idToken: tokens.idToken,
          accessExpiresAt: tokens.accessExpiresAt,
          createdAt: now,
          hubCheckedAt: now,
        });
      });
      return cookie;
    },

    async currentUser(cookie) {
      if (!cookie) return { status: "sign-in-required" };
      const id = sessionId(cookie);
      const [found] = await db
        .select({
          sub: users.sub,
          username: users.username,
          timeZone: users.timeZone,
          accessExpiresAt: sessions.accessExpiresAt,
        })
        .from(sessions)
        .innerJoin(users, eq(users.sub, sessions.sub))
        .where(eq(sessions.id, id));
      if (!found) return { status: "sign-in-required" };
      const user = { sub: found.sub, username: found.username, timeZone: found.timeZone ?? defaultTimeZone };
      if (found.accessExpiresAt > clock.now()) return { status: "signed-in", user };

      return db.transaction(async (tx): Promise<CurrentUser> => {
        const [locked] = await tx.select().from(sessions).where(eq(sessions.id, id)).for("update");
        if (!locked) return { status: "sign-in-required" };
        // Another request renewed it while this one waited for the lock.
        if (locked.accessExpiresAt > clock.now()) return { status: "signed-in", user };

        const renewal = await hub.renew(locked.refreshToken);
        if (renewal.outcome === "refused") {
          await tx.delete(sessions).where(eq(sessions.id, id));
          // The Hub no longer accepts the User: no more pushes to their devices.
          await tx.delete(pushDevices).where(eq(pushDevices.sub, locked.sub));
          return { status: "sign-in-required" };
        }
        if (renewal.outcome === "unavailable") return { status: "hub-unavailable" };
        await tx
          .update(sessions)
          .set({
            refreshToken: renewal.tokens.refreshToken,
            idToken: renewal.tokens.idToken ?? locked.idToken,
            accessExpiresAt: renewal.tokens.accessExpiresAt,
            hubCheckedAt: clock.now(),
          })
          .where(eq(sessions.id, id));
        return { status: "signed-in", user };
      });
    },

    async endEverywhere(cookie) {
      if (!cookie) return null;
      const [ended] = await db.delete(sessions).where(eq(sessions.id, sessionId(cookie))).returning({ sub: sessions.sub, idToken: sessions.idToken });
      if (!ended) return null;
      await db.delete(sessions).where(eq(sessions.sub, ended.sub));
      return ended.idToken;
    },

    async eraseUser(sub) {
      await db.transaction(async (tx) => {
        await passOnSharedCalendars(tx, sub);
        await erasing?.(tx, sub);
        // Sessions, settings, preferences, shares with them and their
        // remaining (unshared) calendars with all events go with the User
        // (ON DELETE CASCADE); events they made elsewhere lose `created_by`.
        await tx.delete(users).where(eq(users.sub, sub));
      });
    },
  };
}

/** Sessions are stored by a hash of the cookie, so the table holds no usable cookies. */
export function sessionId(cookie: string): string {
  return createHash("sha256").update(cookie).digest("base64url");
}

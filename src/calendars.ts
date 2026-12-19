import { and, asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Clock } from "./clock.ts";
import { calendars } from "./db/schema.ts";
import type { User } from "./sessions.ts";

/**
 * Calendars and who may do what with them. Every route that touches a
 * calendar or its events asks `access` first: it is the one place access
 * is decided (today only owners; sharing roles extend it).
 */
export interface Calendars {
  /** Gives the User a default calendar unless they have one. Safe to call at every sign-in, concurrently. */
  ensureDefault(user: User): Promise<void>;
  /** The calendars the User can see, default first. */
  list(user: User): Promise<CalendarView[]>;
  /** The User's default calendar, where new events land. */
  defaultFor(user: User): Promise<CalendarView | null>;
  /** The User's role on a calendar, or null if they can't see it (answer 404, not 403). */
  access(user: User, calendarId: string): Promise<Role | null>;
  /** Ids of the calendars the User can see (for range queries). */
  visibleIds(user: User): Promise<string[]>;
}

export type Role = "owner";

export interface CalendarView {
  id: string;
  name: string;
  color: string;
  description: string;
  isDefault: boolean;
  role: Role;
}

/** Colors offered for calendars; the first is the default calendar's. */
export const CALENDAR_COLORS = ["#4f6bed", "#0b8043", "#d50000", "#f4511e", "#8e24aa", "#039be5", "#e67c73", "#616161"];

export function createCalendars(db: NodePgDatabase, clock: Clock): Calendars {
  async function owned(user: User) {
    return db
      .select()
      .from(calendars)
      .where(eq(calendars.ownerSub, user.sub))
      .orderBy(asc(calendars.createdAt), asc(calendars.id));
  }

  function view(row: typeof calendars.$inferSelect): CalendarView {
    return {
      id: row.id,
      name: row.name,
      color: row.color,
      description: row.description,
      isDefault: row.isDefault,
      role: "owner",
    };
  }

  return {
    async ensureDefault(user) {
      // The partial unique index allows one default per owner, so a second
      // sign-in racing this one inserts nothing.
      await db
        .insert(calendars)
        .values({ ownerSub: user.sub, name: user.username, color: CALENDAR_COLORS[0]!, isDefault: true, createdAt: clock.now() })
        .onConflictDoNothing();
    },

    async list(user) {
      const rows = await owned(user);
      return rows.map(view).sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
    },

    async defaultFor(user) {
      const [row] = await db
        .select()
        .from(calendars)
        .where(and(eq(calendars.ownerSub, user.sub), eq(calendars.isDefault, true)));
      return row ? view(row) : null;
    },

    async access(user, calendarId) {
      if (!isUuid(calendarId)) return null;
      const [row] = await db
        .select({ ownerSub: calendars.ownerSub })
        .from(calendars)
        .where(eq(calendars.id, calendarId));
      return row?.ownerSub === user.sub ? "owner" : null;
    },

    async visibleIds(user) {
      return (await owned(user)).map((c) => c.id);
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids are UUIDs; anything else can't name a row (and would make Postgres throw). */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

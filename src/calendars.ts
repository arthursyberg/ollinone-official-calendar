import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Clock } from "./clock.ts";
import { calendarPreferences, calendars } from "./db/schema.ts";
import type { User } from "./sessions.ts";

/**
 * Calendars and who may do what with them. Every route that touches a
 * calendar or its events asks `access` first: it is the one place access
 * is decided (today only owners; sharing roles extend it).
 */
export interface Calendars {
  /** Gives the User a default calendar unless they have one. Safe to call at every sign-in, concurrently. */
  ensureDefault(user: Pick<User, "sub" | "username">): Promise<void>;
  /** The calendars the User can see, in their order. */
  list(user: User): Promise<CalendarView[]>;
  /** A new calendar owned by the User, last in their order. */
  create(user: User, input: NewCalendar): Promise<CalendarView>;
  /** Applies `changes`; "not-found" if the User can't see the calendar or may not make them. */
  update(user: User, calendarId: string, changes: CalendarChanges): Promise<CalendarView | "not-found">;
  /** Puts the User's calendars in this order; false unless `ids` names each of them exactly once. */
  reorder(user: User, ids: string[]): Promise<boolean>;
  /** Deletes a calendar the User owns, with its events. The default can't go ("default"): make another the default first. */
  remove(user: User, calendarId: string): Promise<"deleted" | "default" | "not-found">;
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
  /** Hidden from this User's views (their preference, not the calendar's). */
  hidden: boolean;
  role: Role;
}

export interface NewCalendar {
  name: string;
  color?: string;
  description?: string;
}

/** Colors offered for calendars; the first is the default calendar's. */
export const CALENDAR_COLORS = ["#4f6bed", "#0b8043", "#d50000", "#f4511e", "#8e24aa", "#039be5", "#e67c73", "#616161"];

const COLOR = /^#[0-9a-f]{6}$/;
const MAX = { name: 200, description: 5000 };

type Parsed<T> = { ok: true; value: T } | { ok: false };

/** Reads a new calendar from a JSON body: a non-blank `name`, optional `color` (`#rrggbb`) and `description`. */
export function parseNewCalendar(body: unknown): Parsed<NewCalendar> {
  const parsed = parseCalendarChanges(body);
  if (!parsed.ok || parsed.value.name === undefined) return { ok: false };
  const { name, color, description } = parsed.value;
  return { ok: true, value: { name, ...(color === undefined ? {} : { color }), ...(description === undefined ? {} : { description }) } };
}

export interface CalendarChanges {
  name?: string;
  color?: string;
  description?: string;
  /** The User's own preference; anyone who can see the calendar may set it. */
  hidden?: boolean;
  /** Only `true`: the default moves here from the old one. */
  isDefault?: true;
}

/** Reads the fields a calendar edit may set; unknown fields are ignored. */
export function parseCalendarChanges(body: unknown): Parsed<CalendarChanges> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false };
  const b = body as Record<string, unknown>;
  const changes: CalendarChanges = {};
  if (b.name !== undefined) {
    if (typeof b.name !== "string") return { ok: false };
    const name = b.name.trim();
    if (name === "" || name.length > MAX.name) return { ok: false };
    changes.name = name;
  }
  if (b.color !== undefined) {
    if (typeof b.color !== "string") return { ok: false };
    const color = b.color.toLowerCase();
    if (!COLOR.test(color)) return { ok: false };
    changes.color = color;
  }
  if (b.description !== undefined) {
    if (typeof b.description !== "string" || b.description.length > MAX.description) return { ok: false };
    changes.description = b.description;
  }
  if (b.hidden !== undefined) {
    if (typeof b.hidden !== "boolean") return { ok: false };
    changes.hidden = b.hidden;
  }
  if (b.isDefault !== undefined) {
    if (b.isDefault !== true) return { ok: false };
    changes.isDefault = true;
  }
  return { ok: true, value: changes };
}

export function createCalendars(db: NodePgDatabase, clock: Clock): Calendars {
  /** The User's calendars with their preferences, in the User's order. */
  async function owned(user: User, tx: NodePgDatabase = db) {
    return tx
      .select({ calendar: calendars, hidden: calendarPreferences.hidden })
      .from(calendars)
      .leftJoin(calendarPreferences, and(eq(calendarPreferences.calendarId, calendars.id), eq(calendarPreferences.sub, user.sub)))
      .where(eq(calendars.ownerSub, user.sub))
      .orderBy(
        sql`${calendarPreferences.position} asc nulls last`,
        desc(calendars.isDefault),
        asc(calendars.createdAt),
        asc(calendars.id),
      );
  }

  /** Stores `ids` as the User's order, first to last. */
  async function writeOrder(tx: NodePgDatabase, user: User, ids: string[]) {
    if (ids.length === 0) return;
    await tx
      .insert(calendarPreferences)
      .values(ids.map((calendarId, position) => ({ sub: user.sub, calendarId, position })))
      .onConflictDoUpdate({
        target: [calendarPreferences.sub, calendarPreferences.calendarId],
        set: { position: sql`excluded.position` },
      });
  }

  /**
   * Serializes changes to one User's calendars (order, default), so two
   * at once can't interleave.
   */
  async function lockOwner(tx: NodePgDatabase, user: User) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('calendars:' || ${user.sub}))`);
  }

  function view(row: typeof calendars.$inferSelect, hidden: boolean | null): CalendarView {
    return {
      id: row.id,
      name: row.name,
      color: row.color,
      description: row.description,
      isDefault: row.isDefault,
      hidden: hidden ?? false,
      role: "owner",
    };
  }

  async function access(user: User, calendarId: string): Promise<Role | null> {
    if (!isUuid(calendarId)) return null;
    const [row] = await db.select({ ownerSub: calendars.ownerSub }).from(calendars).where(eq(calendars.id, calendarId));
    return row?.ownerSub === user.sub ? "owner" : null;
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
      return (await owned(user)).map((r) => view(r.calendar, r.hidden));
    },

    async create(user, input) {
      return db.transaction(async (tx) => {
        await lockOwner(tx, user);
        const existing = (await owned(user, tx)).map((r) => r.calendar.id);
        const count = existing.length;
        const [row] = await tx
          .insert(calendars)
          .values({
            ownerSub: user.sub,
            name: input.name,
            color: input.color ?? CALENDAR_COLORS[count % CALENDAR_COLORS.length]!,
            description: input.description ?? "",
            createdAt: clock.now(),
          })
          .returning();
        await writeOrder(tx, user, [...existing, row!.id]);
        return view(row!, false);
      });
    },

    async update(user, calendarId, changes) {
      const role = await access(user, calendarId);
      const { hidden, isDefault, ...details } = changes;
      // Sharing: the default is the User's own calendar; details are owner-only.
      const ownerOnly = isDefault || Object.keys(details).length > 0;
      if (!role || (ownerOnly && role !== "owner")) return "not-found";
      return db.transaction(async (tx) => {
        if (isDefault) {
          await lockOwner(tx, user);
          const [exists] = await tx.select({ id: calendars.id }).from(calendars).where(eq(calendars.id, calendarId));
          if (!exists) return "not-found";
        }
        if (Object.keys(details).length > 0) {
          await tx.update(calendars).set(details).where(eq(calendars.id, calendarId));
        }
        if (isDefault) {
          // Two statements, since the one-default index is checked row by
          // row; the lock (taken first) keeps concurrent moves from
          // colliding on it, and a concurrent delete from leaving no default.
          await tx
            .update(calendars)
            .set({ isDefault: false })
            .where(and(eq(calendars.ownerSub, user.sub), eq(calendars.isDefault, true), ne(calendars.id, calendarId)));
          await tx.update(calendars).set({ isDefault: true }).where(eq(calendars.id, calendarId));
        }
        if (hidden !== undefined) {
          await tx
            .insert(calendarPreferences)
            .values({ sub: user.sub, calendarId, hidden })
            .onConflictDoUpdate({ target: [calendarPreferences.sub, calendarPreferences.calendarId], set: { hidden } });
        }
        const [row] = await tx
          .select({ calendar: calendars, hidden: calendarPreferences.hidden })
          .from(calendars)
          .leftJoin(calendarPreferences, and(eq(calendarPreferences.calendarId, calendars.id), eq(calendarPreferences.sub, user.sub)))
          .where(eq(calendars.id, calendarId));
        // Deleted meanwhile.
        return row ? view(row.calendar, row.hidden) : "not-found";
      });
    },

    async reorder(user, ids) {
      return db.transaction(async (tx) => {
        await lockOwner(tx, user);
        const current = (await owned(user, tx)).map((r) => r.calendar.id);
        const named = new Set(ids);
        if (named.size !== ids.length || ids.length !== current.length || !current.every((id) => named.has(id))) return false;
        await writeOrder(tx, user, ids);
        return true;
      });
    },

    async remove(user, calendarId) {
      if ((await access(user, calendarId)) !== "owner") return "not-found";
      return db.transaction(async (tx) => {
        // Under the owner's lock, so a concurrent "make this the default" can't slip in.
        await lockOwner(tx, user);
        const [row] = await tx.select({ isDefault: calendars.isDefault }).from(calendars).where(eq(calendars.id, calendarId));
        if (!row) return "not-found";
        if (row.isDefault) return "default";
        // Its events and everyone's preferences go with it (ON DELETE CASCADE).
        await tx.delete(calendars).where(eq(calendars.id, calendarId));
        return "deleted";
      });
    },

    async defaultFor(user) {
      const [row] = await db
        .select()
        .from(calendars)
        .where(and(eq(calendars.ownerSub, user.sub), eq(calendars.isDefault, true)));
      return row ? view(row, null) : null;
    },

    access,

    async visibleIds(user) {
      return (await owned(user)).map((r) => r.calendar.id);
    },
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids are UUIDs; anything else can't name a row (and would make Postgres throw). */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

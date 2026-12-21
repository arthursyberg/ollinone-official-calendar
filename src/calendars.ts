import { and, asc, desc, eq, ne, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { alias } from "drizzle-orm/pg-core";
import type { Clock } from "./clock.ts";
import { calendarPreferences, calendarShares, calendars, users } from "./db/schema.ts";
import type { User } from "./sessions.ts";

/**
 * Calendars, sharing, and who may do what. Every route that touches a
 * calendar or its events asks `access` first and reads what the role allows
 * from `canManage` and `eventAccess`: together they are the one place
 * access is decided.
 */
export interface Calendars {
  /** Gives the User a default calendar unless they have one. Safe to call at every sign-in, concurrently. */
  ensureDefault(user: Pick<User, "sub" | "username">): Promise<void>;
  /** The calendars the User can see (their own and those shared with them), in their order. */
  list(user: User): Promise<CalendarView[]>;
  /** A new calendar owned by the User, last in their order. */
  create(user: User, input: NewCalendar): Promise<CalendarView>;
  /**
   * Applies `changes`; "not-found" if the User can't see the calendar,
   * "forbidden" if they may not make them. Name, description and default
   * are the owner's; anyone may set `hidden`, and a non-owner's `color` is
   * their own.
   */
  update(user: User, calendarId: string, changes: CalendarChanges): Promise<CalendarView | "not-found" | "forbidden">;
  /** Puts the User's calendars in this order; false unless `ids` names each of them exactly once. */
  reorder(user: User, ids: string[]): Promise<boolean>;
  /** Deletes a calendar the User owns, with its events. The default can't go ("default"): make another the default first. */
  remove(user: User, calendarId: string): Promise<"deleted" | "default" | "not-found" | "forbidden">;
  /** Who else the calendar is shared with, oldest first (owner only). */
  shares(user: User, calendarId: string): Promise<Share[] | "not-found" | "forbidden">;
  /**
   * Shares the calendar with the User named `username`, or changes their
   * role (owner only). "unknown-user" if Calendar has never seen them,
   * "self" for the owner.
   */
  share(user: User, calendarId: string, username: string, role: SharedRole): Promise<Share | "not-found" | "forbidden" | "unknown-user" | "self">;
  /** Changes the role of someone the calendar is shared with (owner only). */
  changeShare(user: User, calendarId: string, sub: string, role: SharedRole): Promise<Share | "not-found" | "forbidden">;
  /** Ends a share: the owner removes anyone; a recipient removes themself (leaves). */
  unshare(user: User, calendarId: string, sub: string): Promise<"removed" | "not-found" | "forbidden">;
  /** The User's default calendar, where new events land. */
  defaultFor(user: User): Promise<CalendarView | null>;
  /** The User's role on a calendar, or null if they can't see it (answer 404, not 403). */
  access(user: User, calendarId: string): Promise<Role | null>;
  /** Ids of the calendars the User can see (for range queries). */
  visibleIds(user: User): Promise<string[]>;
  /** The User's role on each calendar they can see. */
  roles(user: User): Promise<Map<string, Role>>;
}

/** The roles a calendar can be shared with. */
export const SHARED_ROLES = ["editor", "viewer", "freebusy"] as const;
export type SharedRole = (typeof SHARED_ROLES)[number];
export type Role = "owner" | SharedRole;

/** Only the owner renames, recolors (for everyone), describes, deletes and shares a calendar. */
export function canManage(role: Role | null): role is "owner" {
  return role === "owner";
}

/**
 * What a role may do with one event: "edit" it (owner, editor: create,
 * change, delete), "read" it (viewer), or see it only as a busy block
 * ("busy": the free/busy role, and viewers for private events). Busy
 * blocks leave out events marked free.
 */
export function eventAccess(role: Role, visibility: "default" | "public" | "private"): "edit" | "read" | "busy" {
  if (role === "owner" || role === "editor") return "edit";
  if (role === "viewer" && visibility !== "private") return "read";
  return "busy";
}

export interface Share {
  sub: string;
  username: string;
  role: SharedRole;
}

export interface CalendarView {
  id: string;
  name: string;
  /** The calendar's color, or for a calendar shared with this User, their own choice if they made one. */
  color: string;
  description: string;
  /** This User's own default calendar (never one shared with them). */
  isDefault: boolean;
  /** Hidden from this User's views (their preference, not the calendar's). */
  hidden: boolean;
  role: Role;
  /** Null for a calendar whose owner was erased and that had no editor to pass to ("deleted user"). */
  owner: { sub: string; username: string } | null;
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
  /** The owner's sets the calendar's color; anyone else's is their own. */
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

/** Reads a role to share with. */
export function parseSharedRole(value: unknown): SharedRole | null {
  return SHARED_ROLES.includes(value as never) ? (value as SharedRole) : null;
}

export function createCalendars(db: NodePgDatabase, clock: Clock): Calendars {
  const myShare = alias(calendarShares, "my_share");
  const owner = alias(users, "owner");

  /** The calendars the User can see, with their preferences, in the User's order (or just `calendarId`). */
  async function visible(user: User, tx: NodePgDatabase = db, calendarId?: string) {
    const mine = eq(calendars.ownerSub, user.sub);
    return tx
      .select({
        calendar: calendars,
        hidden: calendarPreferences.hidden,
        color: calendarPreferences.color,
        role: myShare.role,
        ownerUsername: owner.username,
      })
      .from(calendars)
      .leftJoin(owner, eq(owner.sub, calendars.ownerSub))
      .leftJoin(myShare, and(eq(myShare.calendarId, calendars.id), eq(myShare.sub, user.sub)))
      .leftJoin(calendarPreferences, and(eq(calendarPreferences.calendarId, calendars.id), eq(calendarPreferences.sub, user.sub)))
      .where(and(or(mine, sql`${myShare.sub} is not null`), calendarId === undefined ? undefined : eq(calendars.id, calendarId)))
      .orderBy(
        // Positioned first; then own calendars (default first), then shared ones, oldest first.
        sql`${calendarPreferences.position} asc nulls last`,
        // (Coalesced: an ownerless calendar makes `mine` null, which sorts first.)
        sql`coalesce(${mine}, false) desc`,
        sql`coalesce(${mine} and ${calendars.isDefault}, false) desc`,
        sql`coalesce(${myShare.createdAt}, ${calendars.createdAt}) asc`,
        asc(calendars.id),
      );
  }

  type Row = Awaited<ReturnType<typeof visible>>[number];

  function view(user: User, row: Row): CalendarView {
    const c = row.calendar;
    const isOwner = c.ownerSub === user.sub;
    return {
      id: c.id,
      name: c.name,
      color: (!isOwner && row.color) || c.color,
      description: c.description,
      isDefault: isOwner && c.isDefault,
      hidden: row.hidden ?? false,
      role: isOwner ? "owner" : (row.role as SharedRole),
      owner: c.ownerSub && row.ownerUsername !== null ? { sub: c.ownerSub, username: row.ownerUsername } : null,
    };
  }

  function ownRow(user: User, calendar: typeof calendars.$inferSelect): Row {
    return { calendar, hidden: null, color: null, role: null, ownerUsername: user.username };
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

  /** Keeps the calendar from being deleted until the transaction ends; false if it's already gone. */
  async function holdCalendar(tx: NodePgDatabase, calendarId: string) {
    const [row] = await tx.select({ id: calendars.id }).from(calendars).where(eq(calendars.id, calendarId)).for("share");
    return row !== undefined;
  }

  async function access(user: User, calendarId: string): Promise<Role | null> {
    if (!isUuid(calendarId)) return null;
    const [row] = await db
      .select({ ownerSub: calendars.ownerSub, role: myShare.role })
      .from(calendars)
      .leftJoin(myShare, and(eq(myShare.calendarId, calendars.id), eq(myShare.sub, user.sub)))
      .where(eq(calendars.id, calendarId));
    if (!row) return null;
    if (row.ownerSub === user.sub) return "owner";
    return (row.role as SharedRole | null) ?? null;
  }

  async function sharesOf(tx: NodePgDatabase, calendarId: string, sub?: string): Promise<Share[]> {
    const rows = await tx
      .select({ sub: calendarShares.sub, username: users.username, role: calendarShares.role })
      .from(calendarShares)
      .innerJoin(users, eq(users.sub, calendarShares.sub))
      .where(and(eq(calendarShares.calendarId, calendarId), sub === undefined ? undefined : eq(calendarShares.sub, sub)))
      .orderBy(asc(calendarShares.createdAt), asc(calendarShares.sub));
    return rows.map((r) => ({ ...r, role: r.role as SharedRole }));
  }

  /** Shares with `sub` or changes their role, holding the calendar; null if it's gone. */
  async function upsertShare(calendarId: string, sub: string, role: SharedRole): Promise<Share | null> {
    return db.transaction(async (tx) => {
      if (!(await holdCalendar(tx, calendarId))) return null;
      await tx
        .insert(calendarShares)
        .values({ calendarId, sub, role, createdAt: clock.now() })
        .onConflictDoUpdate({ target: [calendarShares.calendarId, calendarShares.sub], set: { role } });
      return (await sharesOf(tx, calendarId, sub))[0] ?? null;
    });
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
      return (await visible(user)).map((r) => view(user, r));
    },

    async create(user, input) {
      return db.transaction(async (tx) => {
        await lockOwner(tx, user);
        const existing = await visible(user, tx);
        const ownCount = existing.filter((r) => r.calendar.ownerSub === user.sub).length;
        const [row] = await tx
          .insert(calendars)
          .values({
            ownerSub: user.sub,
            name: input.name,
            color: input.color ?? CALENDAR_COLORS[ownCount % CALENDAR_COLORS.length]!,
            description: input.description ?? "",
            createdAt: clock.now(),
          })
          .returning();
        await writeOrder(tx, user, [...existing.map((r) => r.calendar.id), row!.id]);
        return { ...view(user, ownRow(user, row!)), hidden: false };
      });
    },

    async update(user, calendarId, changes) {
      const role = await access(user, calendarId);
      if (!role) return "not-found";
      const { hidden, isDefault, color, ...rest } = changes;
      const owner = canManage(role);
      const details = { ...rest, ...(owner && color !== undefined ? { color } : {}) };
      if (!owner && (isDefault || Object.keys(details).length > 0)) return "forbidden";
      const preference = { ...(hidden === undefined ? {} : { hidden }), ...(!owner && color !== undefined ? { color } : {}) };
      return db.transaction(async (tx) => {
        if (isDefault) await lockOwner(tx, user);
        if (!(await holdCalendar(tx, calendarId))) return "not-found";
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
        if (Object.keys(preference).length > 0) {
          await tx
            .insert(calendarPreferences)
            .values({ sub: user.sub, calendarId, ...preference })
            .onConflictDoUpdate({ target: [calendarPreferences.sub, calendarPreferences.calendarId], set: preference });
        }
        const [row] = await visible(user, tx, calendarId);
        // Unshared meanwhile.
        return row ? view(user, row) : "not-found";
      });
    },

    async reorder(user, ids) {
      return db.transaction(async (tx) => {
        await lockOwner(tx, user);
        const current = (await visible(user, tx)).map((r) => r.calendar.id);
        const named = new Set(ids);
        if (named.size !== ids.length || ids.length !== current.length || !current.every((id) => named.has(id))) return false;
        await writeOrder(tx, user, ids);
        return true;
      });
    },

    async remove(user, calendarId) {
      const role = await access(user, calendarId);
      if (!role) return "not-found";
      if (!canManage(role)) return "forbidden";
      return db.transaction(async (tx) => {
        // Under the owner's lock, so a concurrent "make this the default" can't slip in.
        await lockOwner(tx, user);
        const [row] = await tx.select({ isDefault: calendars.isDefault }).from(calendars).where(eq(calendars.id, calendarId));
        if (!row) return "not-found";
        if (row.isDefault) return "default";
        // Its events, shares and everyone's preferences go with it (ON DELETE CASCADE).
        await tx.delete(calendars).where(eq(calendars.id, calendarId));
        return "deleted";
      });
    },

    async shares(user, calendarId) {
      const role = await access(user, calendarId);
      if (!role) return "not-found";
      if (!canManage(role)) return "forbidden";
      return sharesOf(db, calendarId);
    },

    async share(user, calendarId, username, role) {
      const mine = await access(user, calendarId);
      if (!mine) return "not-found";
      if (!canManage(mine)) return "forbidden";
      // Hub usernames are unique, but one stored here can be stale (renamed
      // since that User last opened Calendar): the newest record wins.
      const [person] = await db
        .select({ sub: users.sub })
        .from(users)
        .where(eq(users.username, username))
        .orderBy(desc(users.createdAt))
        .limit(1);
      if (!person) return "unknown-user";
      if (person.sub === user.sub) return "self";
      return (await upsertShare(calendarId, person.sub, role)) ?? "not-found";
    },

    async changeShare(user, calendarId, sub, role) {
      const mine = await access(user, calendarId);
      if (!mine) return "not-found";
      if (!canManage(mine)) return "forbidden";
      if ((await sharesOf(db, calendarId, sub)).length === 0) return "not-found";
      return (await upsertShare(calendarId, sub, role)) ?? "not-found";
    },

    async unshare(user, calendarId, sub) {
      const mine = await access(user, calendarId);
      if (!mine) return "not-found";
      if (!canManage(mine) && sub !== user.sub) return "forbidden";
      return db.transaction(async (tx) => {
        // One unshare per calendar at a time, so the last two members of an
        // ownerless calendar leaving at once can't each see the other stay.
        await tx.select({ id: calendars.id }).from(calendars).where(eq(calendars.id, calendarId)).for("update");
        const removed = await tx
          .delete(calendarShares)
          .where(and(eq(calendarShares.calendarId, calendarId), eq(calendarShares.sub, sub)))
          .returning({ sub: calendarShares.sub });
        if (removed.length === 0) return "not-found";
        // Their place, hidden flag and color go too: sharing again starts afresh.
        await tx
          .delete(calendarPreferences)
          .where(and(eq(calendarPreferences.calendarId, calendarId), eq(calendarPreferences.sub, sub)));
        // An ownerless calendar (its owner erased) goes once its last member leaves.
        await tx.execute(sql`
          delete from ${calendars}
          where ${calendars.id} = ${calendarId} and ${calendars.ownerSub} is null
            and not exists (select 1 from ${calendarShares} where ${calendarShares.calendarId} = ${calendarId})`);
        return "removed";
      });
    },

    async defaultFor(user) {
      const [row] = await db
        .select()
        .from(calendars)
        .where(and(eq(calendars.ownerSub, user.sub), eq(calendars.isDefault, true)));
      return row ? view(user, ownRow(user, row)) : null;
    },

    access,

    async visibleIds(user) {
      return (await visible(user)).map((r) => r.calendar.id);
    },

    async roles(user) {
      return new Map((await visible(user)).map((r) => [r.calendar.id, view(user, r).role]));
    },
  };
}

/**
 * User Deletion's part for calendars, inside the erasing transaction and
 * before the User's row goes: each calendar of theirs that is shared passes
 * to its longest-standing editor (shared with earliest), or with none is
 * left without an owner, read-only for the rest. Unshared ones are left to
 * go with the User (ON DELETE CASCADE).
 */
export async function passOnSharedCalendars(tx: NodePgDatabase, sub: string): Promise<void> {
  const owned = await tx
    .select({ id: calendars.id })
    .from(calendars)
    .where(eq(calendars.ownerSub, sub))
    .orderBy(asc(calendars.id))
    .for("update");
  for (const { id } of owned) {
    const members = await tx
      .select({ sub: calendarShares.sub, role: calendarShares.role })
      .from(calendarShares)
      .where(eq(calendarShares.calendarId, id))
      .orderBy(asc(calendarShares.createdAt), asc(calendarShares.sub))
      .for("update");
    if (members.length === 0) continue;
    const heir = members.find((m) => m.role === "editor");
    if (heir) {
      // The owner is never listed among the shares.
      await tx.delete(calendarShares).where(and(eq(calendarShares.calendarId, id), eq(calendarShares.sub, heir.sub)));
    }
    // The heir keeps their own default; an ownerless calendar is nobody's.
    await tx
      .update(calendars)
      .set({ ownerSub: heir?.sub ?? null, isDefault: false })
      .where(eq(calendars.id, id));
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids are UUIDs; anything else can't name a row (and would make Postgres throw). */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

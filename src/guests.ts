import { and, asc, desc, eq, gte } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { declineWhileAway } from "./away.ts";
import { eventAccess, type Role } from "./calendars.ts";
import { calendars, eventEmailGuests, eventGuests, events, users } from "./db/schema.ts";

/**
 * Guests of events (invitations): who is invited, what they answered and
 * proposed, and what being a guest lets a User do. The organizer is the
 * owner of the event's calendar; the calendar's owner and editors manage
 * guests ("edit" access). A guest sees the event in full wherever its
 * calendar is (even private, even with no access to that calendar), on
 * their own default calendar, and may answer, propose a new time and, as the
 * organizer allows (`GuestPermissions`), see the other guests, invite
 * others and change the event. Used by `src/events.ts` (reading, editing,
 * occurrences) and `src/invitations.ts` (the invitation routes).
 */

export const RESPONSES = ["needsAction", "accepted", "declined", "tentative"] as const;
export type GuestResponse = (typeof RESPONSES)[number];

/** What an event's guests may do; the organizer sets it per event. */
export interface GuestPermissions {
  seeGuests: boolean;
  invite: boolean;
  modify: boolean;
}

export const DEFAULT_GUEST_PERMISSIONS: GuestPermissions = { seeGuests: true, invite: true, modify: false };

/** A guest's proposed new time; for a repeating event, for the occurrence `occurrence` names (its original start). */
export interface Proposal {
  start: Date;
  end: Date;
  occurrence?: Date;
}

/** A guest as an event lists them. `proposal` shows only to the organizer side and the guest who made it. */
export interface Guest {
  sub: string;
  username: string;
  response: GuestResponse;
  /** What their answer came with: the message of the out of office that declined it (#21); null for none. */
  message: string | null;
  proposal: Proposal | null;
}

/** The User's own invitation to an event. */
export interface Invitation {
  response: GuestResponse;
  hidden: boolean;
}

export type GuestRow = typeof eventGuests.$inferSelect;

/**
 * What the User may do with an event, given their calendar role (if any),
 * their guest row (if any) and the event's (or occurrence's) visibility:
 * "edit" (owner, editor: also manages guests), "guest" (invited; sees it in
 * full), "read" (viewer), "busy" (a busy block only), or null (nothing).
 */
export type EventLevel = "edit" | "guest" | "read" | "busy";

export function levelOf(role: Role | null, guest: GuestRow | null, visibility: "default" | "public" | "private"): EventLevel | null {
  const access = role && eventAccess(role, visibility);
  if (access === "edit") return "edit";
  if (guest) return "guest";
  return access;
}

export function permissionsOf(row: typeof events.$inferSelect): GuestPermissions {
  return { seeGuests: row.guestsSeeGuests, invite: row.guestsInvite, modify: row.guestsModify };
}

export function permissionColumns(p: Partial<GuestPermissions>) {
  return {
    ...(p.seeGuests === undefined ? {} : { guestsSeeGuests: p.seeGuests }),
    ...(p.invite === undefined ? {} : { guestsInvite: p.invite }),
    ...(p.modify === undefined ? {} : { guestsModify: p.modify }),
  };
}

/** Reads `guestPermissions` from a JSON body (any of the three flags); null if malformed. */
export function parseGuestPermissions(value: unknown): Partial<GuestPermissions> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const out: Partial<GuestPermissions> = {};
  for (const key of ["seeGuests", "invite", "modify"] as const) {
    const v = (value as Record<string, unknown>)[key];
    if (v === undefined) continue;
    if (typeof v !== "boolean") return null;
    out[key] = v;
  }
  return out;
}

/** The User's guest row for an event, if invited. */
export async function guestRow(db: NodePgDatabase, eventId: string, sub: string): Promise<GuestRow | null> {
  const [row] = await db.select().from(eventGuests).where(and(eq(eventGuests.eventId, eventId), eq(eventGuests.sub, sub)));
  return row ?? null;
}

/** The User's invitations, by event id. */
export async function invitationsOf(db: NodePgDatabase, sub: string): Promise<Map<string, GuestRow>> {
  const rows = await db.select().from(eventGuests).where(eq(eventGuests.sub, sub));
  return new Map(rows.map((r) => [r.eventId, r]));
}

/** The event's organizer: its calendar's owner (null: "deleted user", an ownerless calendar). */
export async function organizerOf(db: NodePgDatabase, calendarId: string): Promise<{ sub: string; username: string } | null> {
  const [row] = await db
    .select({ sub: users.sub, username: users.username })
    .from(calendars)
    .innerJoin(users, eq(users.sub, calendars.ownerSub))
    .where(eq(calendars.id, calendarId));
  return row ?? null;
}

/**
 * The event's guests as `viewer` (the User asking, at `level`) may see
 * them: everyone, with proposals, for "edit"; everyone for "read"; for a
 * guest everyone if the organizer lets guests see the guest list
 * (otherwise only themself), with only their own proposal.
 */
export async function guestsFor(
  db: NodePgDatabase,
  eventId: string,
  viewer: string,
  level: EventLevel,
  permissions: GuestPermissions,
): Promise<Guest[]> {
  const rows = await db
    .select({ guest: eventGuests, username: users.username })
    .from(eventGuests)
    .innerJoin(users, eq(users.sub, eventGuests.sub))
    .where(eq(eventGuests.eventId, eventId))
    .orderBy(asc(eventGuests.createdAt), asc(eventGuests.sub));
  return rows
    .filter(({ guest }) => level !== "guest" || permissions.seeGuests || guest.sub === viewer)
    .map(({ guest, username }) => ({
      sub: guest.sub,
      username,
      response: guest.response as GuestResponse,
      message: guest.message,
      proposal: level === "edit" || guest.sub === viewer ? proposalOf(guest) : null,
    }));
}

export function proposalOf(row: GuestRow): Proposal | null {
  if (!row.proposedStart || !row.proposedEnd) return null;
  return { start: row.proposedStart, end: row.proposedEnd, ...(row.proposedFor ? { occurrence: row.proposedFor } : {}) };
}

/**
 * The User named `username` (the newest record wins: a stored username
 * can be stale), or null if Calendar has never seen them.
 */
export async function findUser(db: NodePgDatabase, username: string): Promise<{ sub: string; username: string } | null> {
  const [person] = await db
    .select({ sub: users.sub, username: users.username })
    .from(users)
    .where(eq(users.username, username))
    .orderBy(desc(users.createdAt))
    .limit(1);
  return person ?? null;
}

/**
 * Invites `subs` to the event (unanswered, or declined for those out of
 * office then: `declineWhileAway`); those already invited stay as they are.
 * Answers those newly invited.
 */
export async function addGuests(db: NodePgDatabase, eventId: string, subs: string[], now: Date): Promise<string[]> {
  if (subs.length === 0) return [];
  const added = await db
    .insert(eventGuests)
    .values(subs.map((sub) => ({ eventId, sub, createdAt: now })))
    .onConflictDoNothing()
    .returning({ sub: eventGuests.sub });
  await declineWhileAway(
    db,
    eventId,
    added.map((g) => g.sub),
  );
  return added.map((a) => a.sub);
}

/** Whether anyone is invited to the event. */
export async function hasGuests(db: NodePgDatabase, eventId: string): Promise<boolean> {
  const [row] = await db.select({ sub: eventGuests.sub }).from(eventGuests).where(eq(eventGuests.eventId, eventId)).limit(1);
  if (row) return true;
  // Guests outside the Hub (#18) count too.
  const [email] = await db.select({ id: eventEmailGuests.id }).from(eventEmailGuests).where(eq(eventEmailGuests.eventId, eventId)).limit(1);
  return email !== undefined;
}

/**
 * A "this and following" split: the new series gets the same guests, with
 * their answers and hidden flags (it is the same meeting going on), and
 * the proposals made for its occurrences, which leave the old series.
 */
export async function copyGuestsToSplit(db: NodePgDatabase, fromId: string, toId: string, splitAt: Date): Promise<void> {
  const rows = await db.select().from(eventGuests).where(eq(eventGuests.eventId, fromId));
  if (rows.length === 0) return;
  await db.insert(eventGuests).values(
    rows.map((r) => {
      const moves = r.proposedFor !== null && r.proposedFor >= splitAt;
      return {
        ...r,
        eventId: toId,
        proposedStart: moves ? r.proposedStart : null,
        proposedEnd: moves ? r.proposedEnd : null,
        proposedFor: moves ? r.proposedFor : null,
      };
    }),
  );
  await db
    .update(eventGuests)
    .set({ proposedStart: null, proposedEnd: null, proposedFor: null })
    .where(and(eq(eventGuests.eventId, fromId), gte(eventGuests.proposedFor, splitAt)));
}

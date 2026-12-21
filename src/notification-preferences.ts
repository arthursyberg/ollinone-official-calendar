import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { notificationPreferences } from "./db/schema.ts";

/**
 * Which kinds of notification a User gets (#17): `reminders`,
 * `invitations` (they're invited), `changes` (an event they're invited to
 * changed or was cancelled, or they were uninvited) and `answers` (a guest
 * of theirs answered or proposed a new time). All on until the User says
 * otherwise. The notification worker checks them as it delivers, so a
 * choice applies to what's already queued too, and covers both the push
 * and a reminder's in-page alert.
 */
export interface NotificationPreferences {
  reminders: boolean;
  invitations: boolean;
  changes: boolean;
  answers: boolean;
}

export type NotificationKind = keyof NotificationPreferences;

export const ALL_NOTIFICATIONS: NotificationPreferences = { reminders: true, invitations: true, changes: true, answers: true };

const KINDS = Object.keys(ALL_NOTIFICATIONS) as NotificationKind[];

/** The kind of a queued notification, by its payload's `type`. */
const KIND_OF: Record<string, NotificationKind> = {
  reminder: "reminders",
  invited: "invitations",
  changed: "changes",
  cancelled: "changes",
  answered: "answers",
  proposed: "answers",
};

export async function preferencesOf(db: NodePgDatabase, sub: string): Promise<NotificationPreferences> {
  const [row] = await db.select().from(notificationPreferences).where(eq(notificationPreferences.sub, sub));
  if (!row) return ALL_NOTIFICATIONS;
  const { sub: _sub, ...preferences } = row;
  return preferences;
}

/** Applies `changes` (any of the kinds) on top of the User's choices; answers the result. */
export async function updatePreferences(db: NodePgDatabase, sub: string, changes: Partial<NotificationPreferences>): Promise<NotificationPreferences> {
  // One statement: concurrent changes to different kinds both stick.
  const [row] = await db
    .insert(notificationPreferences)
    .values({ sub, ...changes })
    .onConflictDoUpdate({ target: notificationPreferences.sub, set: Object.keys(changes).length > 0 ? changes : { sub } })
    .returning();
  const { sub: _sub, ...preferences } = row!;
  return preferences;
}

/** Whether the User wants a notification whose payload has this `type` (unknown types: yes). */
export async function wants(db: NodePgDatabase, sub: string, type: string): Promise<boolean> {
  const kind = KIND_OF[type];
  return kind === undefined || (await preferencesOf(db, sub))[kind];
}

/** Reads preference changes from a JSON body: any of the kinds, each a boolean; null if malformed. */
export function parsePreferences(body: unknown): Partial<NotificationPreferences> | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const out: Partial<NotificationPreferences> = {};
  for (const kind of KINDS) {
    const value = (body as Record<string, unknown>)[kind];
    if (value === undefined) continue;
    if (typeof value !== "boolean") return null;
    out[kind] = value;
  }
  return out;
}

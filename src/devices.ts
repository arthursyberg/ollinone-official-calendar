import { and, asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isUuid } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { pushDevices } from "./db/schema.ts";
import { validTarget } from "./push.ts";
import type { User } from "./sessions.ts";

/**
 * The devices (browsers' Web Push subscriptions) that get a User's
 * notifications. A browser subscribes once per User: registering an
 * endpoint that is already known replaces its keys and moves it to this
 * User (someone else signed in on that browser).
 */
export interface Devices {
  list(user: User): Promise<Device[]>;
  register(user: User, input: NewDevice): Promise<Device>;
  remove(user: User, id: string): Promise<boolean>;
}

export interface Device {
  id: string;
  name: string;
  /** The push service's address for the browser; lets a page tell which device it is. */
  endpoint: string;
  createdAt: Date;
  /** When a notification last reached it. */
  lastUsedAt: Date | null;
}

export interface NewDevice {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  name: string;
}

const MAX_NAME = 200;

/** Reads a subscription (`PushSubscription.toJSON()` plus a `name`) from a JSON body. */
export function parseNewDevice(body: unknown): NewDevice | null {
  if (typeof body !== "object" || body === null) return null;
  const { endpoint, keys, name = "" } = body as Record<string, unknown>;
  if (typeof endpoint !== "string" || typeof keys !== "object" || keys === null) return null;
  const { p256dh, auth } = keys as Record<string, unknown>;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (typeof name !== "string" || name.length > MAX_NAME) return null;
  if (!validTarget({ endpoint, p256dh, auth })) return null;
  return { endpoint, keys: { p256dh, auth }, name: name.trim() || "Browser" };
}

export function createDevices(db: NodePgDatabase, clock: Clock): Devices {
  const shown = {
    id: pushDevices.id,
    name: pushDevices.name,
    endpoint: pushDevices.endpoint,
    createdAt: pushDevices.createdAt,
    lastUsedAt: pushDevices.lastUsedAt,
  };
  return {
    list(user) {
      return db.select(shown).from(pushDevices).where(eq(pushDevices.sub, user.sub)).orderBy(asc(pushDevices.createdAt), asc(pushDevices.id));
    },

    async register(user, input) {
      const keys = { p256dh: input.keys.p256dh, auth: input.keys.auth, name: input.name };
      const [device] = await db
        .insert(pushDevices)
        .values({ sub: user.sub, endpoint: input.endpoint, ...keys, createdAt: clock.now() })
        .onConflictDoUpdate({ target: pushDevices.endpoint, set: { sub: user.sub, ...keys } })
        .returning(shown);
      return device!;
    },

    async remove(user, id) {
      if (!isUuid(id)) return false;
      const gone = await db
        .delete(pushDevices)
        .where(and(eq(pushDevices.id, id), eq(pushDevices.sub, user.sub)))
        .returning({ id: pushDevices.id });
      return gone.length > 0;
    },
  };
}

import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type pg from "pg";
import { sessionId, type Sessions, type User } from "./sessions.ts";

/**
 * Live updates: one Server-Sent Events stream per signed-in browser
 * (`GET /api/updates`), telling it when something it can see has changed
 * so it fetches again. Changes come from triggers in the database
 * (drizzle/0008_live_updates.sql) over Postgres LISTEN/NOTIFY, so every
 * write counts, whichever process or cascade made it, and no Redis is
 * needed (Apps get no pub/sub channels).
 *
 * Events on the stream:
 * - `ready` (data `{}`): listening; whatever the browser fetched before may
 *   be stale, so it fetches again. Sent again after a lost database
 *   connection comes back.
 * - `change` (data `{"calendarId": id | null}`): something the User can
 *   see changed (or stopped being visible to them); null means "anything".
 *   It carries no details: the browser fetches what it may see through the
 *   API, which decides access as always.
 * - `reminder` (data: the notification, `{ type: "reminder", title, body,
 *   url, tag, eventId, occurrence?, start, minutes }`): a reminder came due
 *   (`src/notifications.ts`), for an in-page alert.
 *
 * Only changes the User may see are sent: an event change reaches viewers
 * only when it changes what a viewer sees, and free/busy members only when
 * it changes a busy block. The stream ends when its session ends (sign-out,
 * the Hub refusing renewal, User Deletion), checked at every heartbeat and
 * at once when the session row goes.
 */
export interface Live {
  /** The User's stream, for the session behind `cookie`. */
  stream(c: Context, user: User, cookie: string): Response;
}

export interface LiveDeps {
  pool: pg.Pool;
  sessions: Sessions;
  log: (message: string) => void;
  /** How often each stream checks its session and sends a keep-alive comment. */
  heartbeatMs: number;
  /** Aborts when the server stops: every stream ends and listening stops. */
  signal?: AbortSignal;
}

/** What a trigger announces on `calendar_changes`; see the migration. */
interface Notice {
  /** Null for the User's own data in no calendar (tasks); then only `subs` hear. */
  calendar: string | null;
  subs: string[];
  members?: { viewer: boolean; freebusy: boolean };
}

interface Subscriber {
  sub: string;
  session: string;
  ready: boolean;
  send(event: "ready" | "change" | "reminder", data: unknown): void;
  close(): void;
}

const RETRY_MS = 3000;
const MAX_RECONNECT_MS = 5000;

export function createLive(deps: LiveDeps): Live {
  const subscribers = new Set<Subscriber>();
  let client: pg.PoolClient | null = null;
  let connecting = false;
  let reconnectMs = 250;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = deps.signal?.aborted ?? false;

  deps.signal?.addEventListener("abort", () => {
    stopped = true;
    clearTimeout(reconnectTimer);
    for (const s of subscribers) s.close();
    drop();
  });

  function drop(error?: Error) {
    const lost = client;
    client = null;
    lost?.removeAllListeners("notification");
    lost?.release(error ?? true);
  }

  async function listen() {
    if (stopped || client || connecting) return;
    connecting = true;
    let fresh: pg.PoolClient | null = null;
    try {
      fresh = await deps.pool.connect();
      fresh.on("notification", (message) => void onNotification(message));
      fresh.on("error", (error) => lost(fresh!, error));
      await fresh.query("LISTEN calendar_changes");
      await fresh.query("LISTEN calendar_sessions");
      await fresh.query("LISTEN calendar_alerts");
    } catch (error) {
      connecting = false;
      fresh?.release(error as Error);
      if (!stopped) deps.log(`live updates: can't listen, retrying in ${reconnectMs} ms: ${(error as Error).message}`);
      scheduleReconnect();
      return;
    }
    connecting = false;
    if (stopped) {
      fresh.release(true);
      return;
    }
    client = fresh;
    reconnectMs = 250;
    // Anything may have changed while nobody listened.
    for (const s of subscribers) {
      if (s.ready) s.send("change", { calendarId: null });
      else {
        s.ready = true;
        s.send("ready", {});
      }
    }
  }

  function lost(which: pg.PoolClient, error: Error) {
    if (which !== client) return;
    deps.log(`live updates: lost the database connection: ${error.message}`);
    drop(error);
    scheduleReconnect();
  }

  function scheduleReconnect() {
    if (stopped || subscribers.size === 0) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => void listen(), reconnectMs);
    reconnectMs = Math.min(reconnectMs * 2, MAX_RECONNECT_MS);
  }

  async function onNotification(message: pg.Notification) {
    if (message.channel === "calendar_sessions") {
      for (const s of subscribers) if (s.session === message.payload) s.close();
      return;
    }
    if (message.channel === "calendar_alerts" && message.payload) {
      // A reminder for one User, from the notification worker (src/notifications.ts).
      try {
        const { sub, alert } = JSON.parse(message.payload) as { sub: string; alert: unknown };
        for (const s of subscribers) if (s.ready && s.sub === sub) s.send("reminder", alert);
      } catch (error) {
        deps.log(`live updates: couldn't pass on an alert: ${(error as Error).message}`);
      }
      return;
    }
    if (message.channel !== "calendar_changes" || !message.payload) return;
    try {
      const notice = JSON.parse(message.payload) as Notice;
      const listening = new Set([...subscribers].map((s) => s.sub));
      const to = new Set(notice.subs.filter((sub) => listening.has(sub)));
      if (notice.calendar && notice.members && listening.size > 0) {
        const { rows } = await deps.pool.query<{ sub: string; role: string }>(
          `select owner_sub as sub, 'owner' as role from calendars where id = $1 and owner_sub = any($2)
           union all
           select sub, role from calendar_shares where calendar_id = $1 and sub = any($2)`,
          [notice.calendar, [...listening]],
        );
        for (const { sub, role } of rows) {
          if (role === "owner" || role === "editor" || (role === "viewer" && notice.members.viewer) || (role === "freebusy" && notice.members.freebusy)) {
            to.add(sub);
          }
        }
      }
      for (const s of subscribers) if (s.ready && to.has(s.sub)) s.send("change", { calendarId: notice.calendar });
    } catch (error) {
      deps.log(`live updates: couldn't pass on a change: ${(error as Error).message}`);
    }
  }

  return {
    stream(c, user, cookie) {
      const response = streamSSE(c, async (stream) => {
        let closed = false;
        let wake = () => {};
        const subscriber: Subscriber = {
          sub: user.sub,
          session: sessionId(cookie),
          ready: false,
          send(event, data) {
            if (!closed) void stream.writeSSE({ event, data: JSON.stringify(data) });
          },
          close() {
            closed = true;
            wake();
          },
        };
        stream.onAbort(() => subscriber.close());
        if (stopped) return;
        subscribers.add(subscriber);
        try {
          await stream.write(`retry: ${RETRY_MS}\n\n`);
          if (client) {
            subscriber.ready = true;
            subscriber.send("ready", {});
          } else void listen();

          while (!closed) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, deps.heartbeatMs);
              wake = () => {
                clearTimeout(timer);
                resolve();
              };
            });
            if (closed) break;
            const current = await deps.sessions.currentUser(cookie).catch(() => null);
            if (current?.status === "sign-in-required") break;
            if (!closed) await stream.write(": ping\n\n");
          }
        } finally {
          closed = true;
          subscribers.delete(subscriber);
        }
      });
      // A stream holds its connection for good: once it ends, so does the
      // connection, rather than idling where a stop has to wait for it.
      response.headers.set("connection", "close");
      return response;
    },
  };
}

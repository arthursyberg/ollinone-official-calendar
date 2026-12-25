import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Clock } from "./clock.ts";

/**
 * Fixed-window rate limits for the public routes (guest RSVP links, later
 * booking pages): at most `limit` hits per key per `windowMs`, counted in
 * memory (one process; a restart forgets) and timed by `Clock`.
 */
export interface RateLimiter {
  /** Counts a hit for `key`; false once over the limit (the caller answers 429). */
  hit(key: string): boolean;
  /** Seconds until `key`'s window ends, for `Retry-After`. */
  retryAfter(key: string): number;
}

export function createRateLimiter(clock: Clock, options: { limit: number; windowMs: number }): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>();

  function current(key: string, now: number) {
    const found = windows.get(key);
    if (found && now - found.start < options.windowMs) return found;
    // Forget ended windows now and then, so the map stays small.
    if (windows.size > 10_000) for (const [k, w] of windows) if (now - w.start >= options.windowMs) windows.delete(k);
    const fresh = { start: now, count: 0 };
    windows.set(key, fresh);
    return fresh;
  }

  return {
    hit(key) {
      const window = current(key, clock.now().getTime());
      window.count++;
      return window.count <= options.limit;
    },
    retryAfter(key) {
      const now = clock.now().getTime();
      const window = current(key, now);
      return Math.max(1, Math.ceil((window.start + options.windowMs - now) / 1000));
    },
  };
}

/**
 * The visitor's IP address. Requests reach Calendar through the Hub's
 * Caddy, which always sets `Cf-Connecting-Ip` (from Cloudflare's edge, or
 * the remote address when missing); without it, the socket's peer.
 */
export function clientIp(c: Context): string {
  const forwarded = c.req.header("cf-connecting-ip")?.trim();
  if (forwarded) return forwarded;
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

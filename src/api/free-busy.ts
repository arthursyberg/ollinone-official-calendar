import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import type { FreeBusy, Interval } from "../free-busy.ts";
import { DAY_MS, parseInstant } from "../time.ts";

const MAX_USERS = 20;
const MAX_RANGE_MS = 31 * DAY_MS;
const DURATION_MINUTES = { min: 5, max: 24 * 60, default: 60 };

/**
 * `GET /api/free-busy?users=ana,ben&start=&end=&duration=` (Find a time):
 * free/busy over the half-open range `start`–`end` (RFC 3339 instants, at
 * most 31 days) for the signed-in User and the Users named in `users`
 * (comma-separated usernames, at most 20; ones Calendar doesn't know are
 * left out), and suggested slots of `duration` minutes (5–1440, default
 * 60) in it.
 *
 * Answers `{ people: [{ sub, username, hidden, timeZone, workingHours:
 * { start, end, days }, busy: [{ start, end }] }], suggestions: [{ start,
 * end }] }`, the signed-in User first. `busy` holds only times, merged,
 * never what the events are. Someone who hides their free/busy is
 * `hidden: true` with `timeZone`, `workingHours` and `busy` null.
 * Suggestions start on the half hour, not in the past, and fit every
 * visible person's working hours (in their own zone) and free time; at
 * most 20, earliest first. Anything malformed is 400 `invalid_query`.
 */
export function freeBusyRoutes(deps: { freeBusy: FreeBusy }): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.get("/", async (c) => {
    const start = parseInstant(c.req.query("start"));
    const end = parseInstant(c.req.query("end"));
    const usernames = [...new Set((c.req.query("users") ?? "").split(",").map((u) => u.trim()).filter(Boolean))];
    const durationText = c.req.query("duration");
    const duration = durationText === undefined ? DURATION_MINUTES.default : Number(durationText);
    if (
      !start ||
      !end ||
      end <= start ||
      end.getTime() - start.getTime() > MAX_RANGE_MS ||
      usernames.length > MAX_USERS ||
      !Number.isInteger(duration) ||
      duration < DURATION_MINUTES.min ||
      duration > DURATION_MINUTES.max
    ) {
      return c.json({ error: "invalid_query" }, 400);
    }
    const answer = await deps.freeBusy.lookup(c.get("user"), usernames, { start, end }, duration * 60_000);
    const times = ({ start, end }: Interval) => ({ start: start.toISOString(), end: end.toISOString() });
    return c.json({
      people: answer.people.map((p) => ({ ...p, busy: p.busy && p.busy.map(times) })),
      suggestions: answer.suggestions.map(times),
    });
  });
  return routes;
}

import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import type { Clock } from "../clock.ts";
import type { People, Person } from "../people.ts";
import { parseQuickAdd } from "../quick-add.ts";
import { formatDate } from "../time.ts";
import { jsonBody } from "./events.ts";

/** The longest text quick add reads. */
const MAX_TEXT = 500;

/**
 * `POST /api/quick-add` `{ text }`: reads plain language ("Lunch with Ana
 * Fri 1pm at Luigi's") into a draft event, on the User's zone and the
 * server's clock, without saving anything (what it understands is listed
 * in `src/quick-add.ts`). The answer is a preview the browser shows, then
 * sends to `POST /api/events` as it is (without `guests`):
 *
 * `{ title, allDay, start, end, timeZone, endTimeZone, location, rrule,
 * guests: [{ name, sub, username }] }`, times as event JSON has them
 * (instants, or dates with the end exclusive when `allDay`). Each guest is
 * a name as typed; `sub` and `username` name the User Calendar knows by
 * that username (any case), or are null when there is none.
 *
 * Empty or longer than 500 characters: 400 `invalid_text`.
 */
export function quickAddRoutes(deps: { clock: Clock; people: People }): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.post("/", async (c) => {
    const body = (await jsonBody(c)) as { text?: unknown } | undefined;
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (text === "" || text.length > MAX_TEXT) return c.json({ error: "invalid_text" }, 400);
    const user = c.get("user");
    const draft = parseQuickAdd(text, { now: deps.clock.now(), timeZone: user.timeZone });
    const guests = await Promise.all(
      draft.guests.map(async (name) => {
        const person = await findPerson(deps.people, user, name);
        return { name, sub: person?.sub ?? null, username: person?.username ?? null };
      }),
    );
    const time = (d: Date) => (draft.allDay ? formatDate(d) : d.toISOString());
    return c.json({
      title: draft.title,
      allDay: draft.allDay,
      start: time(draft.start),
      end: time(draft.end),
      timeZone: draft.timeZone,
      endTimeZone: draft.timeZone,
      location: draft.location,
      rrule: draft.rrule,
      guests,
    });
  });
  return routes;
}

/** The User whose username is `name` (any case; a name with spaces also as one word, then by its first word). */
async function findPerson(people: People, user: Parameters<People["search"]>[0], name: string): Promise<Person | null> {
  for (const candidate of new Set([name, name.replace(/\s+/g, ""), name.split(/\s+/)[0]!])) {
    const found = await people.search(user, candidate, 50);
    const exact = found.find((p) => p.username.toLowerCase() === candidate.toLowerCase());
    if (exact) return exact;
  }
  return null;
}

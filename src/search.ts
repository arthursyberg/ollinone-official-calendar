import { and, ilike, inArray, isNull, or, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { eventAccess, type Calendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { events } from "./db/schema.ts";
import { toMaster } from "./events.ts";
import type { Occurrence } from "./occurrences.ts";
import type { User } from "./sessions.ts";
import { startOfDateIn } from "./time.ts";

/**
 * Searching events: every word of the query must appear (ignoring case)
 * in an event's searchable text, across every calendar the User can see.
 */
export interface Search {
  search(user: User, query: string): Promise<Occurrence[]>;
}

/** The most results one search gives. */
export const MAX_RESULTS = 100;

/** The query's words; none if it is blank. */
export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * What a search looks in for one event (or occurrence). Guests (#14) go
 * here too, and in `wordInRow` below.
 */
function searchableText(fields: { title: string; location: string; description: string }): string {
  return [fields.title, fields.location, fields.description].join("\n").toLowerCase();
}

function matches(text: string, words: string[]): boolean {
  return words.every((w) => text.includes(w));
}

/** The SQL that keeps rows which may contain `word` (the same fields as `searchableText`). */
function wordInRow(word: string): SQL {
  const pattern = `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return or(ilike(events.title, pattern), ilike(events.location, pattern), ilike(events.description, pattern))!;
}

/**
 * Upcoming occurrences (not yet ended) first, soonest first, then past
 * ones, latest first. All-day dates count in `timeZone`.
 */
function inSearchOrder(found: Occurrence[], now: Date, timeZone: string): Occurrence[] {
  const at = (o: Occurrence, time: Date) => (o.allDay ? startOfDateIn(time, timeZone) : time).getTime();
  const upcoming = found.filter((o) => at(o, o.end) > now.getTime()).sort((a, b) => at(a, a.start) - at(b, b.start));
  const past = found.filter((o) => at(o, o.end) <= now.getTime()).sort((a, b) => at(b, b.start) - at(a, a.start));
  return [...upcoming, ...past];
}

export function createSearch(db: NodePgDatabase, clock: Clock, calendars: Calendars): Search {
  return {
    async search(user, query) {
      const words = queryWords(query);
      const roles = await calendars.roles(user);
      if (words.length === 0 || roles.size === 0) return [];
      const rows = await db
        .select()
        .from(events)
        .where(and(inArray(events.calendarId, [...roles.keys()]), isNull(events.rrule), ...words.map(wordInRow)));
      const found: Occurrence[] = [];
      for (const row of rows) {
        const event = toMaster(row);
        // Busy blocks are never found: finding one would tell what it says.
        if (eventAccess(roles.get(event.calendarId)!, event.visibility) === "busy") continue;
        if (!matches(searchableText(event), words)) continue;
        const { id, description: _description, rrule: _rrule, ...fields } = event;
        found.push({ eventId: id, ...fields });
      }
      return inSearchOrder(found, clock.now(), user.timeZone).slice(0, MAX_RESULTS);
    },
  };
}

import { and, ilike, inArray, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { eventAccess, type Calendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { eventExceptions, events } from "./db/schema.ts";
import { fromJson, toMaster } from "./events.ts";
import { starts, type EventException, type Occurrence } from "./occurrences.ts";
import type { Master } from "./series.ts";
import type { User } from "./sessions.ts";
import { startOfDateIn } from "./time.ts";

/**
 * Searching events: every word of the query must appear (ignoring case)
 * in an event's searchable text, across every calendar the User can see.
 * Events the User may see only as busy are never found. Each event gives
 * one result: a repeating one its next matching occurrence (each
 * occurrence is matched and access-checked on its own, since an exception
 * can change its text or make it private), or its last one once it has
 * ended.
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
  const startOf = (o: Occurrence) => (o.allDay ? startOfDateIn(o.start, timeZone) : o.start).getTime();
  const upcoming = found.filter((o) => endOf(o, timeZone) > now.getTime()).sort((a, b) => startOf(a) - startOf(b));
  const past = found.filter((o) => endOf(o, timeZone) <= now.getTime()).sort((a, b) => startOf(b) - startOf(a));
  return [...upcoming, ...past];
}

/** When an occurrence ends; an all-day one at the start of the date after its last in `timeZone`. */
function endOf(o: { allDay: boolean; end: Date }, timeZone: string): number {
  return (o.allDay ? startOfDateIn(o.end, timeZone) : o.end).getTime();
}

/** How far ahead a repeating event's next occurrence is looked for. */
const HORIZON_MS = 100 * 366 * 24 * 60 * 60 * 1000;

/** One occurrence of a series, with its exception's changes applied. */
type Shown = Master & { originalStart?: Date };

function toOccurrence({ id, description: _description, rrule: _rrule, ...fields }: Shown): Occurrence {
  return { eventId: id, ...fields };
}

/**
 * The occurrence of a series a search shows: the soonest upcoming one
 * that `found` accepts, else the latest past one; null if none.
 */
function seriesResult(master: Master, exceptions: EventException[], found: (o: Shown) => boolean, ended: (o: Shown) => boolean, now: Date): Shown | null {
  const candidates: Shown[] = [];
  const changed = new Map(exceptions.map((e) => [e.originalStart.getTime(), e]));
  const duration = master.end.getTime() - master.start.getTime();
  const at = (start: Date): Shown => ({ ...master, start, end: new Date(start.getTime() + duration), originalStart: start });
  // Unchanged occurrences all read as the series does.
  if (found(master)) {
    let last: Shown | null = null;
    for (const start of starts(master, new Date(now.getTime() + HORIZON_MS))) {
      if (changed.has(start.getTime())) continue;
      const occurrence = at(start);
      if (!ended(occurrence)) {
        candidates.push(occurrence);
        last = null;
        break;
      }
      last = occurrence;
    }
    if (last) candidates.push(last);
  }
  for (const exception of exceptions) {
    if (exception.cancelled) continue;
    const occurrence: Shown = { ...at(exception.originalStart), ...exception.changes };
    if (found(occurrence)) candidates.push(occurrence);
  }
  const upcoming = candidates.filter((o) => !ended(o)).sort((a, b) => a.start.getTime() - b.start.getTime());
  const past = candidates.filter(ended).sort((a, b) => b.start.getTime() - a.start.getTime());
  return upcoming[0] ?? past[0] ?? null;
}

export function createSearch(db: NodePgDatabase, clock: Clock, calendars: Calendars): Search {
  async function exceptionsOf(ids: string[]): Promise<Map<string, EventException[]>> {
    const byEvent = new Map<string, EventException[]>();
    if (ids.length === 0) return byEvent;
    for (const row of await db.select().from(eventExceptions).where(inArray(eventExceptions.eventId, ids))) {
      const list = byEvent.get(row.eventId) ?? [];
      list.push({ originalStart: row.originalStart, cancelled: row.cancelled, changes: fromJson(row.changes) });
      byEvent.set(row.eventId, list);
    }
    return byEvent;
  }

  return {
    async search(user, query) {
      const words = queryWords(query);
      const roles = await calendars.roles(user);
      if (words.length === 0 || roles.size === 0) return [];
      const now = clock.now();
      const found = (o: Shown) =>
        // Busy blocks are never found: finding one would tell what it says.
        eventAccess(roles.get(o.calendarId)!, o.visibility) !== "busy" && matches(searchableText(o), words);
      const ended = (o: Shown) => endOf(o, user.timeZone) <= now.getTime();
      // One-off events are narrowed down by the database; a repeating
      // event's exceptions may say anything, so every series is read.
      const rows = await db
        .select()
        .from(events)
        .where(
          and(
            inArray(events.calendarId, [...roles.keys()]),
            or(and(isNull(events.rrule), ...words.map(wordInRow)), isNotNull(events.rrule)),
          ),
        );
      const exceptions = await exceptionsOf(rows.filter((r) => r.rrule).map((r) => r.id));
      const results: Occurrence[] = [];
      for (const row of rows) {
        const master = toMaster(row);
        const shown = master.rrule ? seriesResult(master, exceptions.get(master.id) ?? [], found, ended, now) : found(master) ? master : null;
        if (shown) results.push(toOccurrence(shown));
      }
      return inSearchOrder(results, now, user.timeZone).slice(0, MAX_RESULTS);
    },
  };
}

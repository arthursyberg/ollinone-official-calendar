import { and, eq, gt, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { calendars, eventExceptions, eventGuests, events, users } from "./db/schema.ts";
import { fromJson, toMaster } from "./events.ts";
import { expandOccurrences, type EventException, type Occurrence } from "./occurrences.ts";
import { parseRule } from "./recurrence.ts";
import { DAY_MS, startOfDateIn } from "./time.ts";

/**
 * Out of office and focus time (#21): events of their own `kind` on a
 * calendar the User owns (that owner is "the User" here). Both are always
 * busy and never have guests (`src/events.ts` enforces it).
 *
 * - Out of office: an unanswered invitation during it is declined, with
 *   the out of office's `declineMessage` as the guest's `message`: as the
 *   guest is invited (`declineWhileAway`, called by `addGuests`), when the
 *   out of office is made or changed (`declineInvitationsWhileAway`, for
 *   the invitations already waiting), and when the invitation's event
 *   moves into it (`declineAwayGuests`). Answered invitations are never
 *   changed. A repeating invitation has one answer for the whole series, so
 *   it is declined only when every occurrence falls in out of office (and
 *   only a bounded series, looked at up to `HORIZON_MS` ahead): declining
 *   the series for an absence covering some occurrences would decline the
 *   ones the User can attend too.
 * - Focus time with `silenceNotifications`: the notification worker holds
 *   back the User's pushes while it lasts (`focusSilences`); in-page alerts
 *   still show.
 */
export const EVENT_KINDS = ["event", "outOfOffice", "focusTime"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** How far ahead a repeating invitation is looked at; one going on longer is never declined. */
const HORIZON_MS = 3 * 366 * DAY_MS;
const MAX_OCCURRENCES = 1000;

interface Span {
  start: number;
  end: number;
}

/** An occurrence's time in `zone` (all-day dates begin at that zone's midnight). */
function span(o: Occurrence, zone: string): Span {
  return o.allDay
    ? { start: startOfDateIn(o.start, zone).getTime(), end: startOfDateIn(o.end, zone).getTime() }
    : { start: o.start.getTime(), end: o.end.getTime() };
}

async function zoneOf(db: NodePgDatabase, sub: string): Promise<string> {
  const [row] = await db.select({ timeZone: users.timeZone }).from(users).where(eq(users.sub, sub));
  return row?.timeZone ?? "UTC";
}

async function withExceptions(db: NodePgDatabase, rows: (typeof events.$inferSelect)[]) {
  const ids = rows.filter((r) => r.rrule).map((r) => r.id);
  const found = new Map<string, EventException[]>();
  if (ids.length > 0) {
    for (const e of await db.select().from(eventExceptions).where(inArray(eventExceptions.eventId, ids))) {
      found.set(e.eventId, [...(found.get(e.eventId) ?? []), { originalStart: e.originalStart, cancelled: e.cancelled, changes: fromJson(e.changes) }]);
    }
  }
  return rows.map((r) => ({ ...toMaster(r), exceptions: found.get(r.id) ?? [] }));
}

/** The User's events of `kind` that may have occurrences in [from, to). */
async function ownEventsOf(db: NodePgDatabase, sub: string, kind: EventKind, from: number, to: number, extra?: ReturnType<typeof eq>) {
  const rows = await db
    .select({ event: events })
    .from(events)
    .innerJoin(calendars, eq(calendars.id, events.calendarId))
    .where(
      and(
        eq(calendars.ownerSub, sub),
        eq(events.kind, kind),
        extra,
        or(isNotNull(events.rrule), and(isNull(events.rrule), lt(events.startsAt, new Date(to + DAY_MS)), gt(events.endsAt, new Date(from - DAY_MS)))),
      ),
    );
  return withExceptions(
    db,
    rows.map((r) => r.event),
  );
}

/**
 * Declines the event's invitation for each of `subs` who is out of office
 * all through it, with their out of office's message. Called with the
 * guests just invited.
 */
export async function declineWhileAway(db: NodePgDatabase, eventId: string, subs: string[]): Promise<void> {
  if (subs.length === 0) return;
  const [row] = await db.select().from(events).where(eq(events.id, eventId));
  if (!row) return;
  const rule = row.rrule ? parseRule(row.rrule) : null;
  if (row.rrule && (!rule || (rule.count === undefined && rule.until === undefined))) return;
  const [invitation] = await withExceptions(db, [row]);
  for (const sub of subs) {
    const zone = await zoneOf(db, sub);
    const range = { start: new Date(row.startsAt.getTime() - DAY_MS), end: new Date(row.startsAt.getTime() + HORIZON_MS), timeZone: zone };
    const occurrences = expandOccurrences([invitation!], range);
    if (occurrences.length === 0 || occurrences.length > MAX_OCCURRENCES) continue;
    // A bounded series still running past the horizon isn't looked at.
    if (rule && occurrences.length > 0 && occurrences.at(-1)!.end.getTime() > range.end.getTime() - DAY_MS) continue;
    const spans = occurrences.map((o) => span(o, zone));
    const from = Math.min(...spans.map((s) => s.start));
    const to = Math.max(...spans.map((s) => s.end));
    const away = await ownEventsOf(db, sub, "outOfOffice", from, to);
    if (away.length === 0) continue;
    const messages = new Map(away.map((a) => [a.id, a.declineMessage]));
    const blocks = expandOccurrences(away, { start: new Date(from), end: new Date(to), timeZone: zone }).map((o) => ({
      ...span(o, zone),
      message: messages.get(o.eventId) ?? "",
    }));
    const covering = spans.map((s) => blocks.find((b) => b.start < s.end && b.end > s.start));
    if (covering.some((b) => !b)) continue;
    await db
      .update(eventGuests)
      .set({ response: "declined", message: covering[0]!.message })
      .where(and(eq(eventGuests.eventId, eventId), eq(eventGuests.sub, sub), eq(eventGuests.response, "needsAction")));
  }
}

/** After an event changed (it may have moved): declines its unanswered guests who are now away all through it. */
export async function declineAwayGuests(db: NodePgDatabase, eventId: string): Promise<void> {
  const waiting = await db
    .select({ sub: eventGuests.sub })
    .from(eventGuests)
    .where(and(eq(eventGuests.eventId, eventId), eq(eventGuests.response, "needsAction")));
  await declineWhileAway(
    db,
    eventId,
    waiting.map((g) => g.sub),
  );
}

/** After the User's out of office was made or changed: declines their unanswered invitations it now covers. */
export async function declineInvitationsWhileAway(db: NodePgDatabase, sub: string): Promise<void> {
  const waiting = await db
    .select({ eventId: eventGuests.eventId })
    .from(eventGuests)
    .where(and(eq(eventGuests.sub, sub), eq(eventGuests.response, "needsAction")));
  for (const { eventId } of waiting) await declineWhileAway(db, eventId, [sub]);
}

/** Whether the User is in focus time that silences notifications at `at`. */
export async function focusSilences(db: NodePgDatabase, sub: string, at: Date): Promise<boolean> {
  const focus = await ownEventsOf(db, sub, "focusTime", at.getTime(), at.getTime() + 1, eq(events.silenceNotifications, true));
  if (focus.length === 0) return false;
  return expandOccurrences(focus, { start: at, end: new Date(at.getTime() + 1), timeZone: await zoneOf(db, sub) }).length > 0;
}

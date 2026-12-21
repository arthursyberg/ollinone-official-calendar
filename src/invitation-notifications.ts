import { and, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Clock } from "./clock.ts";
import { eventGuests, notificationJobs, users } from "./db/schema.ts";
import type { GuestResponse } from "./guests.ts";
import type { Master } from "./series.ts";
import { DAY_MS, formatDate, wallTime } from "./time.ts";

/**
 * Invitation notifications (#17): what Users are told by push when they
 * are invited, when an event they're invited to changes or is cancelled,
 * and, as organizer, when a guest answers or proposes a new time. Each
 * becomes a `notification_jobs` row, in the transaction of the change
 * itself, which the notification worker (`src/notifications.ts`) delivers
 * like a reminder, if the User wants that kind (`src/notification-preferences.ts`).
 *
 * Nobody is told about their own doing (`by`). Job keys are
 * `<type>:<eventId>:<sub>` (answers: `answered:<eventId>:<guest>:<sub>`),
 * so a second change before the first is delivered replaces it, and they
 * are the pushes' `tag`, so a device shows only the latest. Cancelling
 * withdraws an invitation or change not yet delivered, and an invitation
 * withdrawn so is not followed by its cancellation.
 *
 * Messages are English, like reminders' (pushes are shown as sent); times
 * are in each recipient's zone.
 */
export type InvitationNotice =
  | { type: "invited"; event: Master; to: string[] }
  /** The event, or (`occurrence`) one occurrence of it, changed. */
  | { type: "changed"; event: Master; to: string[]; occurrence?: Date }
  /**
   * The event is gone (or, with `occurrence`, that occurrence; with
   * `following` too, it and the rest of the series), or the recipients
   * were removed from its guests (`uninvited`).
   */
  | { type: "cancelled"; event: Master; to: string[]; occurrence?: Date; following?: boolean; uninvited?: boolean }
  /** A guest (`by`) answered; to the organizer. */
  | { type: "answered"; event: Master; to: string[]; response: GuestResponse }
  /** A guest (`by`) proposed a new time; to the organizer. */
  | { type: "proposed"; event: Master; to: string[]; start: Date; end: Date };

/** Who did it: they aren't told. Null for Calendar itself. */
export type NoticeBy = { sub: string; username: string } | null;

export interface InvitationNotifier {
  queue(tx: NodePgDatabase, by: NoticeBy, notice: InvitationNotice): Promise<void>;
}

/** What kind of notification a job's `payload.type` is, for the User's preferences. */
export const NOTICE_KINDS = {
  reminder: "reminders",
  invited: "invitations",
  changed: "changes",
  cancelled: "changes",
  answered: "answers",
  proposed: "answers",
} as const;

export function createInvitationNotifier(appUrl: string, clock: Clock): InvitationNotifier {
  return {
    async queue(tx, by, notice) {
      const to = [...new Set(notice.to)].filter((sub) => sub !== by?.sub);
      if (to.length === 0) return;
      const event = notice.event;
      const zones = new Map(
        (await tx.select({ sub: users.sub, timeZone: users.timeZone }).from(users).where(inArray(users.sub, to))).map((u) => [u.sub, u.timeZone]),
      );
      const now = clock.now();
      for (const sub of zones.keys()) {
        const zone = zones.get(sub) ?? event.timeZone;
        const key = notice.type === "answered" || notice.type === "proposed" ? `answered:${event.id}:${by?.sub ?? ""}:${sub}` : `${notice.type}:${event.id}:${sub}`;
        if (notice.type === "cancelled") {
          // Withdraw what wasn't delivered yet; an invitation never seen needs no cancelling.
          const withdrawn = await tx
            .delete(notificationJobs)
            .where(inArray(notificationJobs.key, [`invited:${event.id}:${sub}`, `changed:${event.id}:${sub}`]))
            .returning({ key: notificationJobs.key });
          if (withdrawn.some((j) => j.key.startsWith("invited:")) && !notice.occurrence) continue;
        }
        const payload = { ...message(notice, by, zone), url: dayUrl(appUrl, notice, zone), tag: key, eventId: event.id };
        await tx
          .insert(notificationJobs)
          .values({ sub, key, dueAt: now, payload })
          .onConflictDoUpdate({ target: notificationJobs.key, set: { payload, dueAt: now, attempts: 0 } });
      }
    },
  };
}

/** The guests of an event to tell about it: not those who removed it from their calendar. */
export async function guestsToTell(tx: NodePgDatabase, eventId: string): Promise<string[]> {
  const rows = await tx
    .select({ sub: eventGuests.sub })
    .from(eventGuests)
    .where(and(eq(eventGuests.eventId, eventId), eq(eventGuests.hidden, false)));
  return rows.map((r) => r.sub);
}

const ANSWERS: Record<GuestResponse, string> = {
  accepted: "accepted",
  declined: "declined",
  tentative: "might attend",
  needsAction: "hasn't answered",
};

function message(notice: InvitationNotice, by: NoticeBy, zone: string): { type: string; title: string; body: string } {
  const title = notice.event.title || "(No title)";
  const who = by?.username ?? "Calendar";
  const where = notice.event.location ? ` · ${notice.event.location}` : "";
  const when = whenText(notice.event, zone);
  switch (notice.type) {
    case "invited":
      return { type: "invited", title: `Invitation: ${title}`, body: `${who} invited you · ${when}${where}` };
    case "changed":
      return { type: "changed", title: `Changed: ${title}`, body: `${who} changed it · ${when}${where}` };
    case "cancelled": {
      const what = notice.uninvited
        ? `${who} removed you from the guests`
        : notice.occurrence
          ? `${who} cancelled ${notice.following ? "it from " : ""}${dateText(notice.occurrence, notice.event.allDay ? "UTC" : zone)}`
          : `${who} cancelled it`;
      return { type: "cancelled", title: `Cancelled: ${title}`, body: notice.occurrence ? what : `${what} · ${when}` };
    }
    case "answered":
      return { type: "answered", title: `${who} ${ANSWERS[notice.response]}: ${title}`, body: `${when}${where}` };
    case "proposed":
      return {
        type: "proposed",
        title: `${who} proposed a new time: ${title}`,
        body: whenText({ ...notice.event, start: notice.start, end: notice.end }, zone),
      };
  }
}

/** "Tue 16 Jun, 10:00 – 11:00" in `zone`; all-day events by their dates. */
function whenText(event: Pick<Master, "allDay" | "start" | "end">, zone: string): string {
  if (event.allDay) {
    const last = new Date(event.end.getTime() - DAY_MS);
    const first = dateText(event.start, "UTC");
    return last > event.start ? `${first} – ${dateText(last, "UTC")}, all day` : `${first}, all day`;
  }
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${dateText(event.start, zone)}, ${time.format(event.start)} – ${time.format(event.end)}`;
}

function dateText(instant: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short" }).format(instant);
}

/** The day view of the event (the occurrence named, or a proposal's day). */
function dayUrl(appUrl: string, notice: InvitationNotice, zone: string): string {
  const at = notice.type === "proposed" ? notice.start : (("occurrence" in notice && notice.occurrence) || notice.event.start);
  const day = notice.event.allDay ? formatDate(at) : formatDate(new Date(wallTime(at, zone)));
  return `${appUrl}/?view=day&date=${day}`;
}

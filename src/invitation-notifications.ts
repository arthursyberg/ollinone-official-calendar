import { and, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Clock } from "./clock.ts";
import { eventGuests, notificationJobs, users } from "./db/schema.ts";
import type { GuestResponse } from "./guests.ts";
import { formats, t, type Formats, type MessageKey } from "./i18n.ts";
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

export function createInvitationNotifier(appUrl: string, clock: Clock): InvitationNotifier {
  return {
    async queue(tx, by, notice) {
      const to = [...new Set(notice.to)].filter((sub) => sub !== by?.sub);
      if (to.length === 0) return;
      const event = notice.event;
      const readers = new Map(
        (await tx.select({ sub: users.sub, timeZone: users.timeZone, locale: users.locale }).from(users).where(inArray(users.sub, to))).map((u) => [u.sub, u]),
      );
      const now = clock.now();
      for (const [sub, reader] of readers) {
        const zone = reader.timeZone ?? event.timeZone;
        const f = formats(reader.locale);
        const key = notice.type === "answered" || notice.type === "proposed" ? `answered:${event.id}:${by?.sub ?? ""}:${sub}` : `${notice.type}:${event.id}:${sub}`;
        if (notice.type === "cancelled") {
          // Withdraw what wasn't delivered yet; an invitation never seen needs no cancelling.
          const withdrawn = await tx
            .delete(notificationJobs)
            .where(inArray(notificationJobs.key, [`invited:${event.id}:${sub}`, `changed:${event.id}:${sub}`]))
            .returning({ key: notificationJobs.key });
          if (withdrawn.some((j) => j.key.startsWith("invited:")) && !notice.occurrence) continue;
        }
        const payload = { ...message(notice, by, zone, f), url: dayUrl(appUrl, notice, zone), tag: key, eventId: event.id };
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

const ANSWERED: Record<GuestResponse, MessageKey> = {
  accepted: "notify.acceptedTitle",
  declined: "notify.declinedTitle",
  tentative: "notify.tentativeTitle",
  needsAction: "notify.needsActionTitle",
};

function message(notice: InvitationNotice, by: NoticeBy, zone: string, f: Formats): { type: string; title: string; body: string } {
  const title = notice.event.title || t("common.untitled");
  const who = by?.username ?? t("common.calendar");
  const place = (when: string) => (notice.event.location ? t("time.withPlace", { when, where: notice.event.location }) : when);
  const when = whenText(notice.event, zone, f);
  switch (notice.type) {
    case "invited":
      return { type: "invited", title: t("notify.invitedTitle", { title }), body: place(t("notify.invitedBody", { who, when })) };
    case "changed":
      return { type: "changed", title: t("notify.changedTitle", { title }), body: place(t("notify.changedBody", { who, when })) };
    case "cancelled": {
      const date = notice.occurrence ? f.shortDate(notice.occurrence, notice.event.allDay ? "UTC" : zone) : "";
      const what = notice.uninvited
        ? t("notify.uninvited", { who })
        : notice.occurrence
          ? t(notice.following ? "notify.cancelledFollowing" : "notify.cancelledOccurrence", { who, date })
          : t("notify.cancelledEvent", { who });
      return { type: "cancelled", title: t("notify.cancelledTitle", { title }), body: notice.occurrence ? what : t("notify.cancelledWithTime", { what, when }) };
    }
    case "answered":
      return { type: "answered", title: t(ANSWERED[notice.response], { who, title }), body: place(when) };
    case "proposed":
      return {
        type: "proposed",
        title: t("notify.proposedTitle", { who, title }),
        body: whenText({ ...notice.event, start: notice.start, end: notice.end }, zone, f),
      };
  }
}

/** "Tue 16 Jun, 10:00 – 11:00" in `zone` (in the reader's locale); all-day events by their dates. */
function whenText(event: Pick<Master, "allDay" | "start" | "end">, zone: string, f: Formats): string {
  if (event.allDay) {
    const last = new Date(event.end.getTime() - DAY_MS);
    const first = f.shortDate(event.start, "UTC");
    return last > event.start ? t("time.allDayShortRange", { first, last: f.shortDate(last, "UTC") }) : t("time.allDayShort", { date: first });
  }
  return t("time.range", { date: f.shortDate(event.start, zone), start: f.time(event.start, zone), end: f.time(event.end, zone) });
}

/** The day view of the event (the occurrence named, or a proposal's day). */
function dayUrl(appUrl: string, notice: InvitationNotice, zone: string): string {
  const at = notice.type === "proposed" ? notice.start : (("occurrence" in notice && notice.occurrence) || notice.event.start);
  const day = notice.event.allDay ? formatDate(at) : formatDate(new Date(wallTime(at, zone)));
  return `${appUrl}/?view=day&date=${day}`;
}

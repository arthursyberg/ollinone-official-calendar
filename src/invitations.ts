import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isUuid, type Calendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { eventGuests, events } from "./db/schema.ts";
import { toMaster, type Event, type Events } from "./events.ts";
import {
  addGuests,
  findUser,
  guestRow,
  guestsFor,
  levelOf,
  organizerOf,
  permissionsOf,
  type Guest,
  type GuestResponse,
  type Invitation,
  type Proposal,
} from "./guests.ts";
import type { InvitationNotifier } from "./invitation-notifications.ts";
import type { EmailGuest, OutsideGuests } from "./outside-guests.ts";
import type { User } from "./sessions.ts";

/**
 * Invitations: the organizer's side (adding and removing guests, accepting
 * or declining proposed times) and the guest's (answering, hiding a
 * declined invitation, proposing a new time). Who may do what is decided
 * by `levelOf` (`src/guests.ts`); the event itself is read and changed
 * through `Events`, so accepting a proposal is an ordinary edit.
 */
export interface Invitations {
  /**
   * Invites the User named `username` (the organizer side, or a guest when
   * the organizer lets guests invite others). Inviting someone already
   * invited changes nothing. "organizer" for the calendar's owner,
   * "not-a-meeting" for out of office and focus time (`src/away.ts`).
   */
  invite(
    user: User,
    eventId: string,
    username: string,
  ): Promise<Guest | "not-found" | "forbidden" | "unknown-user" | "organizer" | "not-a-meeting">;
  /** Removes a guest (the organizer side only). */
  uninvite(user: User, eventId: string, sub: string): Promise<"removed" | "not-found" | "forbidden">;
  /**
   * The User's answer, and whether a declined invitation is hidden from
   * their views ("invalid": hiding one not declined). Answering anything
   * but "declined" shows it again.
   */
  respond(user: User, eventId: string, answer: { response?: GuestResponse; hidden?: boolean }): Promise<Invitation | "not-invited" | "invalid">;
  /**
   * A guest proposes a new time (replacing an earlier proposal). A
   * repeating event's proposal names one occurrence. "invalid": times of
   * the wrong kind (dates for all-day events, instants otherwise), an end
   * before the start, or an occurrence missing or not the event's.
   */
  propose(user: User, eventId: string, proposal: Proposal & { dates: boolean }): Promise<Guest | "not-invited" | "invalid">;
  withdraw(user: User, eventId: string): Promise<"withdrawn" | "not-invited">;
  /**
   * Invites a guest outside the Hub by email (who may: as `invite`), who is
   * emailed the invitation. "mail-off" when the Admin hasn't set up SMTP,
   * "too-many" past `MAX_EMAIL_GUESTS`, "not-a-meeting" as `invite`.
   * Inviting an address again changes nothing.
   */
  inviteEmail(user: User, eventId: string, email: string): Promise<EmailGuest | "not-found" | "forbidden" | "mail-off" | "too-many" | "not-a-meeting">;
  /** Removes an outside guest (the organizer side only), who is emailed that. */
  uninviteEmail(user: User, eventId: string, guestId: string): Promise<"removed" | "not-found" | "forbidden">;
  /**
   * The organizer side accepts (the event, or that occurrence alone, moves
   * to the proposed time and the guest's answer becomes "accepted") or
   * declines (the proposal goes) a guest's proposal.
   */
  decide(user: User, eventId: string, sub: string, accept: boolean): Promise<Event | "not-found" | "forbidden" | "invalid">;
}

export function createInvitations(
  db: NodePgDatabase,
  clock: Clock,
  calendars: Calendars,
  events_: Events,
  outside: OutsideGuests,
  notifier?: InvitationNotifier,
): Invitations {
  async function access(user: User, eventId: string) {
    if (!isUuid(eventId)) return null;
    const [row] = await db.select().from(events).where(eq(events.id, eventId));
    if (!row) return null;
    const role = await calendars.access(user, row.calendarId);
    const guest = await guestRow(db, eventId, user.sub);
    const level = levelOf(role, guest, row.visibility as Event["visibility"]);
    if (!level || level === "busy") return null;
    return { row, guest, level };
  }

  async function guestAs(user: User, eventId: string, sub: string, level: "edit" | "guest") {
    const found = await access(user, eventId);
    const list = found ? await guestsFor(db, eventId, user.sub, level, permissionsOf(found.row)) : [];
    return list.find((g) => g.sub === sub) ?? null;
  }

  function setGuest(eventId: string, sub: string, values: Partial<typeof eventGuests.$inferInsert>) {
    return db
      .update(eventGuests)
      .set(values)
      .where(and(eq(eventGuests.eventId, eventId), eq(eventGuests.sub, sub)))
      .returning();
  }

  /** Tells the event's organizer what a guest did. */
  async function tellOrganizer(
    guest: User,
    row: typeof events.$inferSelect,
    what: { type: "answered"; response: GuestResponse } | { type: "proposed"; start: Date; end: Date },
  ) {
    if (!notifier) return;
    const organizer = await organizerOf(db, row.calendarId);
    if (!organizer) return;
    await notifier.queue(db, guest, { ...what, event: toMaster(row), to: [organizer.sub] });
  }

  return {
    async invite(user, eventId, username) {
      const found = await access(user, eventId);
      if (!found) return "not-found";
      if (found.level !== "edit" && !(found.level === "guest" && found.row.guestsInvite)) return "forbidden";
      if (found.row.kind !== "event") return "not-a-meeting";
      const person = await findUser(db, username);
      if (!person) return "unknown-user";
      if (person.sub === (await organizerOf(db, found.row.calendarId))?.sub) return "organizer";
      await db.transaction(async (tx) => {
        const added = await addGuests(tx, eventId, [person.sub], clock.now());
        await notifier?.queue(tx, user, { type: "invited", event: toMaster(found.row), to: added });
      });
      return (await guestAs(user, eventId, person.sub, found.level === "edit" ? "edit" : "guest")) ?? "not-found";
    },

    async uninvite(user, eventId, sub) {
      const found = await access(user, eventId);
      if (!found) return "not-found";
      if (found.level !== "edit") return "forbidden";
      return db.transaction(async (tx) => {
        const removed = await tx
          .delete(eventGuests)
          .where(and(eq(eventGuests.eventId, eventId), eq(eventGuests.sub, sub)))
          .returning();
        const told = removed.filter((r) => !r.hidden).map((r) => r.sub);
        await notifier?.queue(tx, user, { type: "cancelled", event: toMaster(found.row), to: told, uninvited: true });
        return removed.length > 0 ? "removed" : "not-found";
      });
    },

    async respond(user, eventId, answer) {
      const found = await access(user, eventId);
      if (!found?.guest) return "not-invited";
      const response = answer.response ?? (found.guest.response as GuestResponse);
      const hidden = response === "declined" ? (answer.hidden ?? found.guest.hidden) : false;
      if (answer.hidden && response !== "declined") return "invalid";
      // Their own answer replaces an out-of-office decline's message.
      const [row] = await setGuest(eventId, user.sub, { response, hidden, message: null });
      if (row && response !== found.guest.response) await tellOrganizer(user, found.row, { type: "answered", response });
      return row ? { response: row.response as GuestResponse, hidden: row.hidden } : "not-invited";
    },

    async propose(user, eventId, proposal) {
      const found = await access(user, eventId);
      if (!found?.guest) return "not-invited";
      if (proposal.dates !== found.row.allDay || proposal.end <= proposal.start) return "invalid";
      if (found.row.rrule ? !proposal.occurrence || !(await events_.get(user, eventId, proposal.occurrence)) : proposal.occurrence) return "invalid";
      await setGuest(eventId, user.sub, { proposedStart: proposal.start, proposedEnd: proposal.end, proposedFor: proposal.occurrence ?? null });
      await tellOrganizer(user, found.row, { type: "proposed", start: proposal.start, end: proposal.end });
      return (await guestAs(user, eventId, user.sub, "guest")) ?? "not-invited";
    },

    async withdraw(user, eventId) {
      const found = await access(user, eventId);
      if (!found?.guest) return "not-invited";
      await setGuest(eventId, user.sub, { proposedStart: null, proposedEnd: null, proposedFor: null });
      return "withdrawn";
    },

    async inviteEmail(user, eventId, email) {
      const found = await access(user, eventId);
      if (!found) return "not-found";
      if (found.level !== "edit" && !(found.level === "guest" && found.row.guestsInvite)) return "forbidden";
      if (found.row.kind !== "event") return "not-a-meeting";
      if (!outside.enabled) return "mail-off";
      const result = await db.transaction((tx) => outside.invite(tx, eventId, [email]));
      if (result === "too-many") return result;
      return result[0] ?? "not-found";
    },

    async uninviteEmail(user, eventId, guestId) {
      const found = await access(user, eventId);
      if (!found) return "not-found";
      if (found.level !== "edit") return "forbidden";
      return (await db.transaction((tx) => outside.uninvite(tx, eventId, guestId))) ? "removed" : "not-found";
    },

    async decide(user, eventId, sub, accept) {
      const found = await access(user, eventId);
      if (!found) return "not-found";
      if (found.level !== "edit") return "forbidden";
      const guest = await guestRow(db, eventId, sub);
      if (!guest?.proposedStart || !guest.proposedEnd) return "not-found";
      const cleared = { proposedStart: null, proposedEnd: null, proposedFor: null };
      if (accept) {
        const allDay = found.row.allDay;
        const changes = { start: guest.proposedStart, end: guest.proposedEnd, dates: { start: allDay, end: allDay } };
        const target = guest.proposedFor ? { occurrence: guest.proposedFor, scope: "this" as const } : undefined;
        const updated = await events_.update(user, eventId, changes, target);
        if (typeof updated === "string") return updated;
        await setGuest(eventId, sub, { ...cleared, response: "accepted", message: null });
      } else {
        await setGuest(eventId, sub, cleared);
      }
      const event = await events_.get(user, eventId, guest.proposedFor ?? undefined);
      // An accepted proposal may have moved the occurrence: read the series then.
      return event ?? (await events_.get(user, eventId)) ?? "not-found";
    },
  };
}

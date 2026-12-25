import { api, ApiError, type CalendarEvent, type EventInput } from "./api.ts";
import { t } from "./i18n.ts";

/**
 * Undo for the User's last change. Each change made in the app records
 * one `Change`: what to tell the User, and how to put things back. Only
 * the last change can be undone (the spec's "undo my last change").
 *
 * A repeating event is put back whole: `before` is then the series as
 * `api.event(id)` gives it (with its rule and exceptions), not the
 * occurrence that was changed.
 */
export interface Change {
  /** Shown in the status bar, e.g. "Event moved". */
  message: string;
  revert(): Promise<void>;
}

/**
 * The fields that put an event back as it was, calendar, rule, exceptions
 * and guest permissions included. Guests count only when a deleted event is
 * recreated: they are invited again, unanswered (outside guests are
 * emailed a new invitation).
 */
function stored(event: CalendarEvent): EventInput {
  const { id: _id, createdBy: _createdBy, originalStart: _originalStart, organizer: _organizer, invitation: _invitation, guests, emailGuests, ...fields } = event;
  return { ...fields, guests: guests.map((g) => g.username), emailGuests: (emailGuests ?? []).map((g) => g.email) };
}

export const undoable = {
  created: (event: CalendarEvent, message = t("status.created")): Change => ({
    message,
    revert: () => api.deleteEvent(event.id),
  }),
  /** `split` is the series a "this and following" change made, which goes again. */
  edited: (before: CalendarEvent, message = t("status.saved"), split?: CalendarEvent): Change => ({
    message,
    revert: async () => {
      if (split) await api.deleteEvent(split.id);
      await api.updateEvent(before.id, stored(before));
    },
  }),
  /**
   * Put back as it was. An event deleted whole is recreated as a new event:
   * its id changes, nothing else. A series that lost only some occurrences
   * is restored in place.
   */
  deleted: (before: CalendarEvent): Change => ({
    message: t("status.deleted"),
    revert: async () => {
      try {
        await api.updateEvent(before.id, stored(before));
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error;
        await api.createEvent(stored(before));
      }
    },
  }),
};

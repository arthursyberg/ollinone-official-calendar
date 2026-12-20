import { api, type CalendarEvent, type EventInput } from "./api.ts";
import { t } from "./i18n.ts";

/**
 * Undo for the User's last change. Each change made in the app records
 * one `Change`: what to tell the User, and how to put things back. Only
 * the last change can be undone (the spec's "undo my last change").
 */
export interface Change {
  /** Shown in the status bar, e.g. "Event moved". */
  message: string;
  revert(): Promise<void>;
}

/** The fields that put an event back as it was, calendar included. */
function stored(event: CalendarEvent): EventInput {
  const { id: _id, createdBy: _createdBy, ...fields } = event;
  return fields;
}

export const undoable = {
  created: (event: CalendarEvent, message = t("status.created")): Change => ({
    message,
    revert: () => api.deleteEvent(event.id),
  }),
  edited: (before: CalendarEvent, message = t("status.saved")): Change => ({
    message,
    revert: async () => {
      await api.updateEvent(before.id, stored(before));
    },
  }),
  /** Recreated as a new event: its id changes, nothing else. */
  deleted: (before: CalendarEvent): Change => ({
    message: t("status.deleted"),
    revert: async () => {
      await api.createEvent(stored(before));
    },
  }),
};

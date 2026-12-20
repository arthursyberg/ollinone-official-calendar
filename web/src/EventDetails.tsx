import { useEffect, useId, useRef } from "react";
import { personName, type CalendarEvent, type CalendarInfo } from "./api.ts";
import { addDaysToIso, formatDate, formatIsoDate, formatTime } from "./dates.ts";
import { t } from "./i18n.ts";
import { describeRule } from "./recurrence.ts";
import { SavedReminders } from "./Reminders.tsx";

const LONG: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" };

interface Props {
  event: CalendarEvent;
  calendar: CalendarInfo | undefined;
  onClose(): void;
}

/** An event the User may read but not change (a viewer of a shared calendar). */
export function EventDetails({ event, calendar, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const start = new Date(event.start);
  const end = new Date(event.end);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  return (
    <dialog ref={dialog} className="event-dialog event-details" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <h2 id={titleId}>{event.title || t("event.noTitle")}</h2>
      <p>
        {event.allDay
          ? t("eventDetails.allDay", { dates: event.end > addDaysToIso(event.start, 1) ? t("event.range", { start: formatIsoDate(event.start, LONG), end: formatIsoDate(addDaysToIso(event.end, -1), LONG) }) : formatIsoDate(event.start, LONG) })
          : t("eventDetails.timed", { date: formatDate(start, LONG), start: formatTime(start), end: formatTime(end) })}
      </p>
      {event.rrule && <p>{describeRule(event.rrule, event.start.slice(0, 10))}</p>}
      {event.location && <p>{event.location}</p>}
      {event.description && <p className="description">{event.description}</p>}
      <SavedReminders eventId={event.id} />
      <p className="hint">{t("dialog.createdBy", { name: personName(event.createdBy) })}</p>
      {calendar && (
        <p className="hint">
          {t("eventDetails.calendar", { calendar: calendar.name, owner: personName(calendar.owner), showAs: event.showAs === "free" ? t("eventDialog.free") : t("eventDialog.busy") })}
        </p>
      )}
      <div className="actions">
        <span className="spacer" />
        <button type="button" onClick={onClose} autoFocus>
          {t("dialog.close")}
        </button>
      </div>
    </dialog>
  );
}

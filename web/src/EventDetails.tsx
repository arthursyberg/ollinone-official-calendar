import { useEffect, useId, useRef } from "react";
import { personName, type CalendarEvent, type CalendarInfo } from "./api.ts";
import { addDaysToIso, formatDate, formatIsoDate, formatTime } from "./dates.ts";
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
      <h2 id={titleId}>{event.title || "(No title)"}</h2>
      <p>
        {event.allDay
          ? `All day, ${formatIsoDate(event.start, LONG)}${event.end > addDaysToIso(event.start, 1) ? ` – ${formatIsoDate(addDaysToIso(event.end, -1), LONG)}` : ""}`
          : `${formatDate(start, LONG)}, ${formatTime(start)} – ${formatTime(end)}`}
      </p>
      {event.rrule && <p>{describeRule(event.rrule, event.start.slice(0, 10))}</p>}
      {event.location && <p>{event.location}</p>}
      {event.description && <p className="description">{event.description}</p>}
      <SavedReminders eventId={event.id} />
      <p className="hint">Created by {personName(event.createdBy)}</p>
      {calendar && (
        <p className="hint">
          {calendar.name} ({personName(calendar.owner)}) · {event.showAs === "free" ? "Free" : "Busy"}
        </p>
      )}
      <div className="actions">
        <span className="spacer" />
        <button type="button" onClick={onClose} autoFocus>
          Close
        </button>
      </div>
    </dialog>
  );
}

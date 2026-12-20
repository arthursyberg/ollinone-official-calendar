import { useEffect, useId, useRef } from "react";
import { personName, type CalendarEvent, type CalendarInfo } from "./api.ts";
import { formatTime } from "./dates.ts";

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
        {start.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}, {formatTime(start)} – {formatTime(end)}
      </p>
      {event.location && <p>{event.location}</p>}
      {event.description && <p className="description">{event.description}</p>}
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

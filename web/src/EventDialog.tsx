import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, personName, type CalendarEvent, type CalendarInfo, type EventInput, type ShowAs, type Visibility } from "./api.ts";
import { fromLocalInput, toLocalInput } from "./dates.ts";

export type DialogTarget = { kind: "new"; start: Date; end: Date } | { kind: "edit"; event: CalendarEvent };

interface Props {
  target: DialogTarget;
  /** The calendars the event can be put in (those the User can edit), in the User's order. */
  calendars: CalendarInfo[];
  /** Saves the fields; rejects with an ApiError to keep the dialog open. */
  onSave(fields: EventInput): Promise<void>;
  onDelete?(): Promise<void>;
  /** Copies the saved event (not unsaved changes in the dialog). */
  onDuplicate?(): Promise<void>;
  onClose(): void;
  /** The signed-in User's sub: an event someone else created says who. */
  me?: string;
}

/** Creates or edits one event: title, time, calendar, location, description, busy/free, visibility. */
export function EventDialog({ target, calendars, onSave, onDelete, onDuplicate, onClose, me }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const initial = target.kind === "edit" ? target.event : null;
  const [title, setTitle] = useState(initial?.title ?? "");
  const [start, setStart] = useState(toLocalInput(initial ? new Date(initial.start) : (target as { start: Date }).start));
  const [end, setEnd] = useState(toLocalInput(initial ? new Date(initial.end) : (target as { end: Date }).end));
  const [calendarId, setCalendarId] = useState(initial?.calendarId ?? calendars.find((c) => c.isDefault)?.id ?? calendars[0]?.id ?? "");
  const [location, setLocation] = useState(initial?.location ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [showAs, setShowAs] = useState<ShowAs>(initial?.showAs ?? "busy");
  const [visibility, setVisibility] = useState<Visibility>(initial?.visibility ?? "default");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const startAt = fromLocalInput(start);
    const endAt = fromLocalInput(end);
    if (!startAt || !endAt) return setError("Enter a start and an end.");
    if (endAt <= startAt) return setError("The event must end after it starts.");
    setBusy(true);
    setError(null);
    try {
      await onSave({
        title,
        start: startAt.toISOString(),
        end: endAt.toISOString(),
        ...(calendarId ? { calendarId } : {}),
        location,
        description,
        showAs,
        visibility,
      });
    } catch (err) {
      setError(err instanceof ApiError && err.code === "invalid_event" ? "Check the event's details." : "Couldn't save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!onDelete) return;
    setBusy(true);
    try {
      await onDelete();
    } catch {
      setError("Couldn't delete. Try again.");
      setBusy(false);
    }
  }

  async function duplicate() {
    if (!onDuplicate) return;
    setBusy(true);
    try {
      await onDuplicate();
    } catch {
      setError("Couldn't duplicate. Try again.");
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="event-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id={titleId}>{target.kind === "new" ? "New event" : "Edit event"}</h2>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={1000} autoFocus placeholder="(No title)" />
        </label>
        <div className="row">
          <label>
            Start
            <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label>
            End
            <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required />
          </label>
        </div>
        <label>
          Calendar
          <select value={calendarId} onChange={(e) => setCalendarId(e.target.value)}>
            {calendars.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Location
          <input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={1000} />
        </label>
        <label>
          Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={20000} rows={4} />
        </label>
        <div className="row">
          <label>
            Show as
            <select value={showAs} onChange={(e) => setShowAs(e.target.value as ShowAs)}>
              <option value="busy">Busy</option>
              <option value="free">Free</option>
            </select>
          </label>
          <label>
            Visibility
            <select value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>
              <option value="default">Default</option>
              <option value="public">Public</option>
              <option value="private">Private</option>
            </select>
          </label>
        </div>
        {initial && initial.createdBy?.sub !== me && <p className="hint">Created by {personName(initial.createdBy)}</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {onDelete && (
            <button type="button" className="danger" onClick={remove} disabled={busy}>
              Delete
            </button>
          )}
          {onDuplicate && (
            <button type="button" onClick={duplicate} disabled={busy}>
              Duplicate
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}

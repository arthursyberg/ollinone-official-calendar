import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { CALENDAR_COLORS, personName, type CalendarInfo } from "./api.ts";
import { SavedReminders } from "./Reminders.tsx";
import { ROLE_LABELS } from "./SharingSection.tsx";

interface Props {
  /** A calendar shared with the User (not their own). */
  calendar: CalendarInfo;
  /** Saves the User's own color for it; rejects to keep the dialog open. */
  onSave(color: string): Promise<void>;
  /** Leaves the calendar, once the User has confirmed. */
  onLeave(): Promise<void>;
  onClose(): void;
}

/** Settings of a calendar someone shared with the User: whose it is, their own color, and leaving it. */
export function SharedCalendarDialog({ calendar, onSave, onLeave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const confirmId = useId();
  const [color, setColor] = useState(calendar.color);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  useEffect(() => {
    const el = confirm.current;
    if (confirming && el && !el.open) el.showModal();
  }, [confirming]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSave(color);
    } catch {
      setError("Couldn't save. Try again.");
      setBusy(false);
    }
  }

  async function leave() {
    setBusy(true);
    try {
      await onLeave();
    } catch {
      setConfirming(false);
      setError("Couldn't leave. Try again.");
      setBusy(false);
    }
  }

  const colors = CALENDAR_COLORS.includes(calendar.color) ? CALENDAR_COLORS : [calendar.color, ...CALENDAR_COLORS];

  return (
    <dialog ref={dialog} className="calendar-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id={titleId}>Calendar settings</h2>
        <p className="shared-calendar">
          <strong>{calendar.name}</strong>
          <br />
          Shared with you by {personName(calendar.owner)}. You can {ROLE_LABELS[calendar.role as keyof typeof ROLE_LABELS].toLowerCase()}.
        </p>
        {calendar.description && <p className="hint">{calendar.description}</p>}
        <fieldset className="colors">
          <legend>Your color</legend>
          {colors.map((c) => (
            <input
              key={c}
              type="radio"
              name="color"
              value={c}
              aria-label={c}
              checked={color === c}
              onChange={() => setColor(c)}
              style={{ background: c }}
            />
          ))}
        </fieldset>
        {calendar.role !== "freebusy" && <SavedReminders calendarId={calendar.id} label="Default reminders" />}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="danger" onClick={() => setConfirming(true)} disabled={busy}>
            Leave
          </button>
          <span className="spacer" />
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
      {confirming && (
        <dialog
          ref={confirm}
          className="calendar-dialog"
          role="alertdialog"
          aria-labelledby={confirmId}
          onCancel={(e) => {
            e.stopPropagation();
            setConfirming(false);
          }}
          onClose={(e) => e.stopPropagation()}
        >
          <h2 id={confirmId}>Leave {calendar.name}?</h2>
          <p>
            It disappears from your calendars.{" "}
            {calendar.owner ? `Only ${calendar.owner.username} can share it with you again.` : "Nobody can share it with you again."}
          </p>
          <div className="actions">
            <span className="spacer" />
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} autoFocus>
              Cancel
            </button>
            <button type="button" className="primary danger-fill" onClick={leave} disabled={busy}>
              Leave calendar
            </button>
          </div>
        </dialog>
      )}
    </dialog>
  );
}

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { CALENDAR_COLORS, type CalendarInfo, type CalendarInput } from "./api.ts";
import { SavedReminders } from "./Reminders.tsx";
import { SharingSection } from "./SharingSection.tsx";

export type CalendarDialogTarget = { kind: "new" } | { kind: "edit"; calendar: CalendarInfo };

interface Props {
  target: CalendarDialogTarget;
  /** Saves the changed fields; rejects to keep the dialog open. */
  onSave(fields: CalendarInput & { name: string }): Promise<void>;
  /** Deletes the calendar, once the User has confirmed. */
  onDelete?(): Promise<void>;
  onClose(): void;
}

/**
 * Creates a calendar, or edits one the User owns: name, color,
 * description, default, sharing; deletes it after asking. (Calendars shared
 * with the User have `SharedCalendarDialog`.)
 */
export function CalendarDialog({ target, onSave, onDelete, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const confirmId = useId();
  const initial = target.kind === "edit" ? target.calendar : null;
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState(initial?.color ?? CALENDAR_COLORS[1]!);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [makeDefault, setMakeDefault] = useState(initial?.isDefault ?? false);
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
    if (name.trim() === "") return setError("Give the calendar a name.");
    setBusy(true);
    setError(null);
    try {
      await onSave({ name, color, description, ...(makeDefault && !initial?.isDefault ? { isDefault: true as const } : {}) });
    } catch {
      setError("Couldn't save. Try again.");
      setBusy(false);
    }
  }

  async function remove() {
    if (!onDelete) return;
    setBusy(true);
    try {
      await onDelete();
    } catch {
      setConfirming(false);
      setError("Couldn't delete. Try again.");
      setBusy(false);
    }
  }

  const title = target.kind === "new" ? "New calendar" : "Calendar settings";

  return (
    <dialog ref={dialog} className="calendar-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id={titleId}>{title}</h2>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus required />
        </label>
        <fieldset className="colors">
          <legend>Color</legend>
          {CALENDAR_COLORS.map((c) => (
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
        <label>
          Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={5000} rows={3} />
        </label>
        {initial && (
          <label className="inline">
            <input
              type="checkbox"
              checked={makeDefault}
              disabled={initial.isDefault}
              onChange={(e) => setMakeDefault(e.target.checked)}
            />
            Default for new events
          </label>
        )}
        {initial && <SavedReminders calendarId={initial.id} label="Default reminders" />}
        {initial?.isDefault && <p className="hint">To delete this calendar, make another calendar the default first.</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {initial && (
            <button type="button" className="danger" onClick={() => setConfirming(true)} disabled={busy || initial.isDefault}>
              Delete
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
      {initial && <SharingSection calendarId={initial.id} />}
      {confirming && initial && (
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
          <h2 id={confirmId}>Delete {initial.name}?</h2>
          <p>The calendar and all its events will be deleted. This can't be undone.</p>
          <div className="actions">
            <span className="spacer" />
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} autoFocus>
              Cancel
            </button>
            <button type="button" className="primary danger-fill" onClick={remove} disabled={busy}>
              Delete calendar
            </button>
          </div>
        </dialog>
      )}
    </dialog>
  );
}

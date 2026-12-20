import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { CALENDAR_COLORS, personName, type CalendarInfo } from "./api.ts";
import { SavedReminders } from "./Reminders.tsx";
import { t } from "./i18n.ts";
import type { SharedRole } from "./api.ts";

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
      setError(t("dialog.saveFailed"));
      setBusy(false);
    }
  }

  async function leave() {
    setBusy(true);
    try {
      await onLeave();
    } catch {
      setConfirming(false);
      setError(t("sharedCalendar.leaveFailed"));
      setBusy(false);
    }
  }

  const colors = CALENDAR_COLORS.includes(calendar.color) ? CALENDAR_COLORS : [calendar.color, ...CALENDAR_COLORS];

  return (
    <dialog ref={dialog} className="calendar-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id={titleId}>{t("calendarDialog.settings")}</h2>
        <p className="shared-calendar">
          <strong>{calendar.name}</strong>
          <br />
          {t("sharedCalendar.sharedBy", { owner: personName(calendar.owner), role: t(`roleLower.${calendar.role as SharedRole}`) })}
        </p>
        {calendar.description && <p className="hint">{calendar.description}</p>}
        <fieldset className="colors">
          <legend>{t("calendarDialog.yourColor")}</legend>
          {colors.map((c) => (
            <input
              key={c}
              type="radio"
              name="color"
              value={c}
              aria-label={t("color.name", { color: c })}
              checked={color === c}
              onChange={() => setColor(c)}
              style={{ background: c }}
            />
          ))}
        </fieldset>
        {calendar.role !== "freebusy" && <SavedReminders calendarId={calendar.id} label={t("reminders.defaults")} />}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="danger" onClick={() => setConfirming(true)} disabled={busy}>
            {t("sharedCalendar.leave")}
          </button>
          <span className="spacer" />
          <button type="button" onClick={onClose} disabled={busy}>
            {t("dialog.cancel")}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {t("dialog.save")}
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
          <h2 id={confirmId}>{t("sharedCalendar.confirmLeave", { name: calendar.name })}</h2>
          <p>
            {t("sharedCalendar.disappears")}{" "}
            {calendar.owner ? t("sharedCalendar.onlyOwner", { owner: calendar.owner.username }) : t("sharedCalendar.nobody")}
          </p>
          <div className="actions">
            <span className="spacer" />
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} autoFocus>
              {t("dialog.cancel")}
            </button>
            <button type="button" className="primary danger-fill" onClick={leave} disabled={busy}>
              {t("sharedCalendar.leaveCalendar")}
            </button>
          </div>
        </dialog>
      )}
    </dialog>
  );
}

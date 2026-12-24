import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, type Task, type TaskInput } from "./api.ts";
import { t } from "./i18n.ts";

export type TaskDialogTarget = { kind: "new"; dueDate: string | null } | { kind: "edit"; task: Task };

interface Props {
  target: TaskDialogTarget;
  /** Saves the fields; rejects with an ApiError to keep the dialog open. */
  onSave(fields: TaskInput): Promise<void>;
  onDelete?(): Promise<void>;
  onClose(): void;
}

/** Creates or edits one task: title, optional due date and time, notes. */
export function TaskDialog({ target, onSave, onDelete, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const initial = target.kind === "edit" ? target.task : null;
  const [title, setTitle] = useState(initial?.title ?? "");
  const [dueDate, setDueDate] = useState(initial ? (initial.dueDate ?? "") : ((target as { dueDate: string | null }).dueDate ?? ""));
  const [dueTime, setDueTime] = useState(initial?.dueTime ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (dueTime && !dueDate) return setError(t("taskDialog.timeNeedsDate"));
    setBusy(true);
    setError(null);
    try {
      await onSave({ title, notes, dueDate: dueDate || null, dueTime: dueDate && dueTime ? dueTime : null });
    } catch (err) {
      setError(err instanceof ApiError && err.code === "invalid_task" ? t("taskDialog.invalid") : t("dialog.saveFailed"));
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
      setError(t("dialog.deleteFailed"));
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="calendar-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id={titleId} className="dialog-eyebrow">
          {target.kind === "new" ? t("taskDialog.new") : t("taskDialog.edit")}
        </h2>
        <label>
          <span className="visually-hidden">{t("dialog.title")}</span>
          <input className="title-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={1000} autoFocus placeholder={t("taskDialog.placeholder")} />
        </label>
        <div className="row">
          <label>
            {t("taskDialog.dueDate")}
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </label>
          <label>
            {t("taskDialog.dueTime")}
            <input type="time" value={dueTime} onChange={(e) => setDueTime(e.target.value)} />
          </label>
        </div>
        <label>
          {t("taskDialog.notes")}
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={20000} rows={4} />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {onDelete && (
            <button type="button" className="danger" onClick={remove} disabled={busy}>
              {t("dialog.delete")}
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose} disabled={busy}>
            {t("dialog.cancel")}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {t("dialog.save")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

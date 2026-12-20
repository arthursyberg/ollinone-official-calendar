import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError, type ViewSettings } from "./api.ts";
import { weekdayName } from "./dates.ts";
import { NotificationSettings } from "./Notifications.tsx";

interface Props {
  settings: ViewSettings;
  /** Saves the changes; rejects with an ApiError to keep the dialog open. */
  onSave(changes: ViewSettings): Promise<void>;
  onClose(): void;
}

const DAYS = [0, 1, 2, 3, 4, 5, 6];

/** The User's view settings: week start, weekends, working hours, second time zone, custom view length. */
export function SettingsDialog({ settings, onSave, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const zonesId = useId();
  const [weekStart, setWeekStart] = useState(settings.weekStart);
  const [showWeekends, setShowWeekends] = useState(settings.showWeekends);
  const [start, setStart] = useState(settings.workingHours.start);
  // A time input can't hold 24:00; midnight as the end means the end of the day.
  const [end, setEnd] = useState(settings.workingHours.end === "24:00" ? "00:00" : settings.workingHours.end);
  const [days, setDays] = useState(new Set(settings.workingHours.days));
  const [secondTimeZone, setSecondTimeZone] = useState(settings.secondTimeZone ?? "");
  const [customDays, setCustomDays] = useState(String(settings.customDays));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const zones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const endValue = end === "00:00" ? "24:00" : end;
    if (!start || !end || endValue <= start) return setError("Working hours must end after they start.");
    setBusy(true);
    setError(null);
    try {
      await onSave({
        weekStart,
        showWeekends,
        workingHours: { start, end: endValue, days: DAYS.filter((d) => days.has(d)) },
        secondTimeZone: secondTimeZone.trim() || null,
        customDays: Number(customDays),
      });
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "invalid_settings"
          ? "Check the settings: the time zone must be a known one, and the custom view shows 2 to 14 days."
          : "Couldn't save. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  function toggleDay(day: number, on: boolean) {
    const next = new Set(days);
    if (on) next.add(day);
    else next.delete(day);
    setDays(next);
  }

  return (
    <dialog ref={dialog} className="calendar-dialog settings-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id={titleId}>Settings</h2>
        <label>
          Week starts on
          <select value={weekStart} onChange={(e) => setWeekStart(Number(e.target.value))}>
            {DAYS.map((d) => (
              <option key={d} value={d}>
                {weekdayName(d)}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          <input type="checkbox" checked={showWeekends} onChange={(e) => setShowWeekends(e.target.checked)} />
          Show weekends
        </label>
        <div className="row">
          <label>
            Working hours start
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label>
            Working hours end
            <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />
          </label>
        </div>
        <fieldset className="days">
          <legend>Working days</legend>
          {DAYS.map((d) => (
            <label key={d} className="inline">
              <input type="checkbox" aria-label={weekdayName(d)} checked={days.has(d)} onChange={(e) => toggleDay(d, e.target.checked)} />
              {weekdayName(d, "short")}
            </label>
          ))}
        </fieldset>
        <label>
          Second time zone
          <input list={zonesId} value={secondTimeZone} onChange={(e) => setSecondTimeZone(e.target.value)} placeholder="None" />
          <datalist id={zonesId}>
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </label>
        <label>
          Days in custom view
          <input type="number" min={2} max={14} value={customDays} onChange={(e) => setCustomDays(e.target.value)} required />
        </label>
        <NotificationSettings />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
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

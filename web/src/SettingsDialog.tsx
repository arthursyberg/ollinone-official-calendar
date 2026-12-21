import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError, type ViewSettings } from "./api.ts";
import { weekdayName } from "./dates.ts";
import { NotificationPreferenceSettings, NotificationSettings } from "./Notifications.tsx";
import { t } from "./i18n.ts";
import type { Theme } from "./theme.ts";

interface Props {
  settings: ViewSettings;
  /** Saves the changes; rejects with an ApiError to keep the dialog open. */
  onSave(changes: ViewSettings): Promise<void>;
  /** Light, dark or as the device: applies at once, on this device only (theme.ts). */
  theme: Theme;
  onTheme(theme: Theme): void;
  onClose(): void;
}

const DAYS = [0, 1, 2, 3, 4, 5, 6];

/** The User's view settings: week start, weekends, working hours, second time zone, custom view length; and sharing free/busy. */
export function SettingsDialog({ settings, theme, onTheme, onSave, onClose }: Props) {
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
  const [shareFreeBusy, setShareFreeBusy] = useState(settings.shareFreeBusy);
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
    if (!start || !end || endValue <= start) return setError(t("settings.hoursOrder"));
    setBusy(true);
    setError(null);
    try {
      await onSave({
        weekStart,
        showWeekends,
        workingHours: { start, end: endValue, days: DAYS.filter((d) => days.has(d)) },
        secondTimeZone: secondTimeZone.trim() || null,
        customDays: Number(customDays),
        shareFreeBusy,
      });
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "invalid_settings"
          ? t("settings.invalid")
          : t("dialog.saveFailed"),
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
        <h2 id={titleId}>{t("settings.title")}</h2>
        <label>
          {t("settings.weekStart")}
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
          {t("settings.showWeekends")}
        </label>
        <div className="row">
          <label>
            {t("settings.workStart")}
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label>
            {t("settings.workEnd")}
            <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />
          </label>
        </div>
        <fieldset className="days">
          <legend>{t("settings.workDays")}</legend>
          {DAYS.map((d) => (
            <label key={d} className="inline">
              <input type="checkbox" aria-label={weekdayName(d)} checked={days.has(d)} onChange={(e) => toggleDay(d, e.target.checked)} />
              {weekdayName(d, "short")}
            </label>
          ))}
        </fieldset>
        <label>
          {t("settings.secondZone")}
          <input list={zonesId} value={secondTimeZone} onChange={(e) => setSecondTimeZone(e.target.value)} placeholder={t("settings.none")} />
          <datalist id={zonesId}>
            {zones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </label>
        <label>
          {t("settings.customDays")}
          <input type="number" min={2} max={14} value={customDays} onChange={(e) => setCustomDays(e.target.value)} required />
        </label>
        <label className="inline">
          <input type="checkbox" checked={shareFreeBusy} onChange={(e) => setShareFreeBusy(e.target.checked)} aria-describedby={`${titleId}-freebusy`} />
          {t("settings.shareFreeBusy")}
        </label>
        <p className="hint" id={`${titleId}-freebusy`}>
          {t("settings.shareFreeBusyHint")}
        </p>
        <label>
          {t("settings.theme")}
          <select value={theme} onChange={(e) => onTheme(e.target.value as Theme)} aria-describedby={`${titleId}-theme`}>
            <option value="system">{t("settings.themeSystem")}</option>
            <option value="light">{t("settings.themeLight")}</option>
            <option value="dark">{t("settings.themeDark")}</option>
          </select>
        </label>
        <p className="hint" id={`${titleId}-theme`}>
          {t("settings.themeHint")}
        </p>
        <NotificationSettings />
        <NotificationPreferenceSettings />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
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

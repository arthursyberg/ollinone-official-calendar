import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError, type ViewSettings } from "./api.ts";
import { weekdayName } from "./dates.ts";
import { ZoneSelect } from "./EventDialog.tsx";
import { Icon, type IconName } from "./Icon.tsx";
import { t } from "./i18n.ts";
import type { Theme } from "./theme.ts";

interface Props {
  settings: ViewSettings;
  /** Saves the changes; rejects with an ApiError to keep the dialog open. */
  onSave(changes: ViewSettings): Promise<void>;
  /** Light, dark or as the device: applies at once, on this device only (theme.ts). */
  theme: Theme;
  onTheme(theme: Theme): void;
  /** The User's own zone, which every view shows: changes at once. */
  timeZone: string;
  zones: string[];
  onTimeZone(zone: string): void;
  onClose(): void;
}

const DAYS = [0, 1, 2, 3, 4, 5, 6];
const THEMES: { value: Theme; icon: IconName }[] = [
  { value: "system", icon: "settings" },
  { value: "light", icon: "sun" },
  { value: "dark", icon: "moon" },
];

/**
 * The User's settings: their time zone and look (both apply at once),
 * and the view settings saved with Save: week start, weekends, working
 * hours, second time zone, custom view length, and sharing free/busy.
 */
export function SettingsDialog({ settings, theme, onTheme, timeZone, zones, onTimeZone, onSave, onClose }: Props) {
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
  const allZones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);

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
      setError(err instanceof ApiError && err.code === "invalid_settings" ? t("settings.invalid") : t("dialog.saveFailed"));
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

        <section className="settings-section" aria-labelledby={`${titleId}-look`}>
          <h3 id={`${titleId}-look`}>{t("settings.appearance")}</h3>
          <div className="theme-choice" role="radiogroup" aria-label={t("settings.theme")} aria-describedby={`${titleId}-theme`}>
            {THEMES.map(({ value, icon }) => (
              <label key={value}>
                <input type="radio" name="theme" value={value} checked={theme === value} onChange={() => onTheme(value)} />
                <Icon name={icon} size={16} />
                {t(`settings.theme.${value}`)}
              </label>
            ))}
          </div>
          <p className="hint" id={`${titleId}-theme`}>
            {t("settings.themeHint")}
          </p>
        </section>

        <section className="settings-section" aria-labelledby={`${titleId}-time`}>
          <h3 id={`${titleId}-time`}>{t("settings.timeSection")}</h3>
          <div className="row">
            <div className="field">
              <span aria-hidden>{t("nav.timeZone")}</span>
              <ZoneSelect label={t("nav.timeZone")} zones={zones} value={timeZone} onChange={onTimeZone} />
            </div>
            <label>
              {t("settings.secondZone")}
              <input list={zonesId} value={secondTimeZone} onChange={(e) => setSecondTimeZone(e.target.value)} placeholder={t("settings.none")} />
              <datalist id={zonesId}>
                {allZones.map((z) => (
                  <option key={z} value={z} />
                ))}
              </datalist>
            </label>
          </div>
        </section>

        <section className="settings-section" aria-labelledby={`${titleId}-week`}>
          <h3 id={`${titleId}-week`}>{t("settings.weekSection")}</h3>
          <div className="row">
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
            <label>
              {t("settings.customDays")}
              <input type="number" min={2} max={14} value={customDays} onChange={(e) => setCustomDays(e.target.value)} required />
            </label>
          </div>
          <label className="inline">
            <input type="checkbox" checked={showWeekends} onChange={(e) => setShowWeekends(e.target.checked)} />
            {t("settings.showWeekends")}
          </label>
        </section>

        <section className="settings-section" aria-labelledby={`${titleId}-hours`}>
          <h3 id={`${titleId}-hours`}>{t("settings.hoursSection")}</h3>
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
            <legend className="visually-hidden">{t("settings.workDays")}</legend>
            {DAYS.map((d) => (
              <label key={d} className="inline">
                <input type="checkbox" aria-label={weekdayName(d)} checked={days.has(d)} onChange={(e) => toggleDay(d, e.target.checked)} />
                {weekdayName(d, "short")}
              </label>
            ))}
          </fieldset>
          <p className="hint">{t("settings.hoursHint")}</p>
        </section>

        <section className="settings-section" aria-labelledby={`${titleId}-privacy`}>
          <h3 id={`${titleId}-privacy`}>{t("settings.privacySection")}</h3>
          <label className="inline">
            <input type="checkbox" checked={shareFreeBusy} onChange={(e) => setShareFreeBusy(e.target.checked)} aria-describedby={`${titleId}-freebusy`} />
            {t("settings.shareFreeBusy")}
          </label>
          <p className="hint" id={`${titleId}-freebusy`}>
            {t("settings.shareFreeBusyHint")}
          </p>
        </section>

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

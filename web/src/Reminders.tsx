import { useEffect, useId, useState } from "react";
import { api } from "./api.ts";
import { t } from "./i18n.ts";

/** Reminder choices offered, in minutes before the start. Anything else (set elsewhere) is shown too. */
const PRESETS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080];
/** As the server allows (src/reminders.ts). */
const MAX_REMINDERS = 5;

/** "10 minutes before", "1 day before", "At start". */
export function reminderLabel(minutes: number): string {
  if (minutes === 0) return t("reminders.atStart");
  const units = [
    [10080, "reminders.weeksBefore"],
    [1440, "reminders.daysBefore"],
    [60, "reminders.hoursBefore"],
  ] as const;
  for (const [size, key] of units) {
    if (minutes % size === 0) return t(key, { count: minutes / size });
  }
  return t("reminders.minutesBefore", { count: minutes });
}

interface ListProps {
  /** Minutes before, smallest first. */
  value: number[];
  onChange(next: number[]): void;
  label?: string;
  disabled?: boolean;
}

/** Edits a list of reminders: a choice per reminder, Remove, and Add reminder. */
export function ReminderList({ value, onChange, label = t("reminders.label"), disabled }: ListProps) {
  const legendId = useId();
  const tidy = (list: number[]) => [...new Set(list)].sort((a, b) => a - b);
  const next = PRESETS.find((m) => !value.includes(m) && m >= 10) ?? PRESETS.find((m) => !value.includes(m));
  return (
    <fieldset className="reminders" aria-labelledby={legendId} disabled={disabled}>
      <legend id={legendId}>{label}</legend>
      {value.length === 0 && <p className="hint">{t("reminders.none")}</p>}
      {value.map((minutes, i) => (
        <div className="reminder" key={minutes}>
          <select
            aria-label={t("reminders.item", { n: i + 1 })}
            value={minutes}
            onChange={(e) => onChange(tidy(value.map((m) => (m === minutes ? Number(e.target.value) : m))))}
          >
            {tidy([...PRESETS, minutes]).map((m) => (
              <option key={m} value={m} disabled={m !== minutes && value.includes(m)}>
                {reminderLabel(m)}
              </option>
            ))}
          </select>
          <button type="button" aria-label={t("reminders.remove", { when: reminderLabel(minutes) })} onClick={() => onChange(value.filter((m) => m !== minutes))}>
            ×
          </button>
        </div>
      ))}
      {value.length < MAX_REMINDERS && next !== undefined && (
        <button type="button" onClick={() => onChange(tidy([...value, next]))}>
          {t("reminders.add")}
        </button>
      )}
    </fieldset>
  );
}

/**
 * The User's reminders for an event inside the event dialog: shows the
 * saved ones (or the calendar's defaults), and reports changes for the
 * dialog to save (`null`: back to the defaults).
 */
export function EventReminderFields({
  eventId,
  calendarId,
  onChange,
}: {
  /** None for a new event: its calendar's defaults are shown. */
  eventId?: string;
  calendarId: string;
  /** The reminders to save with the event, once the User changed them. */
  onChange(reminders: number[] | null): void;
}) {
  const [state, setState] = useState<{ reminders: number[]; useDefault: boolean } | null>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    let current = true;
    const load = eventId
      ? api.eventReminders(eventId)
      : api.calendarReminders(calendarId).then((reminders) => ({ reminders, useDefault: true }));
    load.then((r) => current && setState(r)).catch(() => current && setState({ reminders: [], useDefault: true }));
    return () => {
      current = false;
    };
  }, [eventId]);

  // A new event (or one still on the defaults) shows the chosen calendar's defaults.
  useEffect(() => {
    if (!state?.useDefault || touched) return;
    let current = true;
    api
      .calendarReminders(calendarId)
      .then((reminders) => current && setState({ reminders, useDefault: true }))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [calendarId]);

  if (!state) return null;
  return (
    <div className="event-reminders">
      <ReminderList
        value={state.reminders}
        onChange={(reminders) => {
          setTouched(true);
          setState({ reminders, useDefault: false });
          onChange(reminders);
        }}
      />
      {state.useDefault ? (
        <p className="hint">{t("reminders.usingDefaults")}</p>
      ) : (
        <button
          type="button"
          className="link"
          onClick={() => {
            setTouched(true);
            setState({ reminders: state.reminders, useDefault: true });
            onChange(null);
            api.calendarReminders(calendarId).then((reminders) => setState({ reminders, useDefault: true })).catch(() => {});
          }}
        >
          {t("reminders.useDefaults")}
        </button>
      )}
    </div>
  );
}

/**
 * Reminders saved as soon as they change: an event the User may only read
 * (`eventId`), or the User's default reminders for a calendar
 * (`calendarId`).
 */
export function SavedReminders(props: { eventId: string } | { calendarId: string; label?: string }) {
  const [value, setValue] = useState<number[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const key = "eventId" in props ? props.eventId : props.calendarId;

  useEffect(() => {
    let current = true;
    const load = "eventId" in props ? api.eventReminders(props.eventId).then((r) => r.reminders) : api.calendarReminders(props.calendarId);
    load.then((r) => current && setValue(r)).catch(() => current && setValue([]));
    return () => {
      current = false;
    };
  }, [key]);

  async function change(next: number[]) {
    setValue(next);
    setStatus(null);
    try {
      const saved =
        "eventId" in props ? (await api.setEventReminders(props.eventId, next)).reminders : await api.setCalendarReminders(props.calendarId, next);
      setValue(saved);
      setStatus(t("reminders.saved"));
    } catch {
      setStatus(t("reminders.saveFailed"));
    }
  }

  if (value === null) return null;
  return (
    <div className="saved-reminders">
      <ReminderList value={value} onChange={change} label={"label" in props && props.label ? props.label : t("reminders.label")} />
      {status && (
        <p className="hint" role="status">
          {status}
        </p>
      )}
    </div>
  );
}

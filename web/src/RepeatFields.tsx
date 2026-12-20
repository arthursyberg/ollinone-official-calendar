import { weekdayName } from "./dates.ts";
import { t } from "./i18n.ts";
import { describeRule, monthlyChoices, ruleFromRepeat, unitName, type Repeat } from "./recurrence.ts";

const WEEK = [1, 2, 3, 4, 5, 6, 0];

interface Props {
  repeat: Repeat;
  /** The event's start date, `YYYY-MM-DD`: what "weekly" and "monthly" follow. */
  start: string;
  onChange(repeat: Repeat): void;
}


/**
 * How an event repeats: never, daily, weekly on chosen days, monthly by
 * date or weekday, yearly, every N, until a date or N times, or a custom
 * iCalendar RRULE. Shows a summary of the rule.
 */
export function RepeatFields({ repeat, start, onChange }: Props) {
  const set = (changes: Partial<Repeat>) => onChange({ ...repeat, ...changes });
  const simple = repeat.kind !== "none" && repeat.kind !== "custom";
  const rule = ruleFromRepeat(repeat, start);

  return (
    <fieldset className="repeat">
      <legend className="visually-hidden">{t("repeat.legend")}</legend>
      <div className="row">
        <label>
          {t("repeat.label")}
          <select aria-label={t("repeat.label")} value={repeat.kind} onChange={(e) => set({ kind: e.target.value as Repeat["kind"] })}>
            <option value="none">{t("repeat.none")}</option>
            <option value="DAILY">{t("repeat.DAILY")}</option>
            <option value="WEEKLY">{t("repeat.WEEKLY")}</option>
            <option value="MONTHLY">{t("repeat.MONTHLY")}</option>
            <option value="YEARLY">{t("repeat.YEARLY")}</option>
            <option value="custom">{t("repeat.custom")}</option>
          </select>
        </label>
        {simple && (
          <label>
            {t("repeat.every")}
            <span className="inline">
              <input
                type="number"
                min={1}
                max={999}
                value={repeat.interval}
                onChange={(e) => set({ interval: Math.max(1, Number(e.target.value) || 1) })}
              />
              {unitName(repeat.kind as Exclude<Repeat["kind"], "none" | "custom">, repeat.interval)}
            </span>
          </label>
        )}
      </div>
      {repeat.kind === "WEEKLY" && (
        <div className="weekdays" role="group" aria-label={t("repeat.on")}>
          {WEEK.map((day) => (
            <label key={day} className="check" title={weekdayName(day, "long")}>
              <input
                type="checkbox"
                aria-label={weekdayName(day, "long")}
                checked={repeat.weekdays.includes(day)}
                onChange={(e) =>
                  set({ weekdays: e.target.checked ? [...repeat.weekdays, day] : repeat.weekdays.filter((d) => d !== day) })
                }
              />
              {weekdayName(day, "short")}
            </label>
          ))}
        </div>
      )}
      {repeat.kind === "MONTHLY" && (
        <label>
          {t("repeat.monthlyOn")}
          <select value={repeat.monthly} onChange={(e) => set({ monthly: e.target.value as Repeat["monthly"] })}>
            <option value="date">{monthlyChoices(start).date}</option>
            <option value="weekday">{monthlyChoices(start).weekday}</option>
          </select>
        </label>
      )}
      {simple && (
        <div className="row">
          <label>
            {t("repeat.ends")}
            <select value={repeat.ends} onChange={(e) => set({ ends: e.target.value as Repeat["ends"] })}>
              <option value="never">{t("repeat.endsNever")}</option>
              <option value="until">{t("repeat.endsUntil")}</option>
              <option value="count">{t("repeat.endsCount")}</option>
            </select>
          </label>
          {repeat.ends === "until" && (
            <label>
              {t("repeat.until")}
              <input type="date" value={repeat.until} min={start} onChange={(e) => set({ until: e.target.value })} required />
            </label>
          )}
          {repeat.ends === "count" && (
            <label>
              {t("repeat.count")}
              <input type="number" min={1} max={9999} value={repeat.count} onChange={(e) => set({ count: Number(e.target.value) })} />
            </label>
          )}
        </div>
      )}
      {repeat.kind === "custom" && (
        <label>
          {t("repeat.rrule")}
          <input
            value={repeat.custom}
            onChange={(e) => set({ custom: e.target.value })}
            placeholder={t("repeat.rrulePlaceholder")}
            spellCheck={false}
            required
          />
        </label>
      )}
      {simple && <p className="hint">{describeRule(rule, start)}</p>}
    </fieldset>
  );
}

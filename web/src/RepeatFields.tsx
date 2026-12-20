import { describeRule, monthlyChoices, ruleFromRepeat, unitName, type Repeat } from "./recurrence.ts";

const WEEK = [1, 2, 3, 4, 5, 6, 0];

interface Props {
  repeat: Repeat;
  /** The event's start date, `YYYY-MM-DD`: what "weekly" and "monthly" follow. */
  start: string;
  onChange(repeat: Repeat): void;
}

function weekdayName(day: number, style: "long" | "short"): string {
  return new Date(Date.UTC(2026, 1, day + 1)).toLocaleDateString("en-US", { weekday: style, timeZone: "UTC" });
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
      <legend className="visually-hidden">Recurrence</legend>
      <div className="row">
        <label>
          Repeat
          <select aria-label="Repeat" value={repeat.kind} onChange={(e) => set({ kind: e.target.value as Repeat["kind"] })}>
            <option value="none">Does not repeat</option>
            <option value="DAILY">Daily</option>
            <option value="WEEKLY">Weekly</option>
            <option value="MONTHLY">Monthly</option>
            <option value="YEARLY">Yearly</option>
            <option value="custom">Custom rule</option>
          </select>
        </label>
        {simple && (
          <label>
            Every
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
        <div className="weekdays" role="group" aria-label="Repeat on">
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
          Monthly on
          <select value={repeat.monthly} onChange={(e) => set({ monthly: e.target.value as Repeat["monthly"] })}>
            <option value="date">{monthlyChoices(start).date}</option>
            <option value="weekday">{monthlyChoices(start).weekday}</option>
          </select>
        </label>
      )}
      {simple && (
        <div className="row">
          <label>
            Ends
            <select value={repeat.ends} onChange={(e) => set({ ends: e.target.value as Repeat["ends"] })}>
              <option value="never">Never</option>
              <option value="until">On a date</option>
              <option value="count">After a number of times</option>
            </select>
          </label>
          {repeat.ends === "until" && (
            <label>
              Until
              <input type="date" value={repeat.until} min={start} onChange={(e) => set({ until: e.target.value })} required />
            </label>
          )}
          {repeat.ends === "count" && (
            <label>
              Occurrences
              <input type="number" min={1} max={9999} value={repeat.count} onChange={(e) => set({ count: Number(e.target.value) })} />
            </label>
          )}
        </div>
      )}
      {repeat.kind === "custom" && (
        <label>
          RRULE
          <input
            value={repeat.custom}
            onChange={(e) => set({ custom: e.target.value })}
            placeholder="FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"
            spellCheck={false}
            required
          />
        </label>
      )}
      {simple && <p className="hint">{describeRule(rule, start)}</p>}
    </fieldset>
  );
}

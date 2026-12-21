import { addDays, formatDate, formatDay, isoDate, monthOf, startOfMonth, startOfWeek, weekdayName } from "./dates.ts";
import { t } from "./i18n.ts";

interface Props {
  /** Any day in the month to show. */
  month: Date;
  weekStart: number;
  /** The chosen day, marked `aria-current="date"`. */
  selected?: Date;
  today: Date;
  /** Number of events on each `YYYY-MM-DD`, to mark busy days. */
  counts?: Map<string, number>;
  /** Puts `data-date` on each day (the year view's days are its cells). */
  dataDates?: boolean;
  onPick(date: Date): void;
}

/**
 * A small month as a table of day buttons, weeks starting on the User's
 * week start: the mini calendar and each month of the year view. Days of
 * other months are left blank, so each date appears once.
 */
export function MonthTable({ month, weekStart, selected, today, counts, dataDates, onPick }: Props) {
  const first = startOfMonth(month);
  const start = startOfWeek(first, weekStart);
  const weeks: Date[][] = [];
  for (let d = start; monthOf(d) === monthOf(first) || d < first; ) {
    const week = Array.from({ length: 7 }, (_, i) => addDays(d, i));
    weeks.push(week);
    d = addDays(d, 7);
  }
  const columns = Array.from({ length: 7 }, (_, i) => (weekStart + i) % 7);

  return (
    <table className="month-table">
      <thead>
        <tr>
          {columns.map((day) => (
            <th key={day} scope="col" aria-label={weekdayName(day)}>
              {weekdayName(day, "narrow")}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.map((week) => (
          <tr key={isoDate(week[0]!)}>
            {week.map((day) => {
              if (monthOf(day) !== monthOf(first)) return <td key={isoDate(day)} />;
              const date = isoDate(day);
              const count = counts?.get(date) ?? 0;
              const name = count > 0 ? t("monthTable.events", { date: formatDate(day), count }) : formatDate(day);
              const classes = ["day-button", date === isoDate(today) && "today", count > 0 && "busy"].filter(Boolean).join(" ");
              return (
                <td key={date}>
                  <button
                    type="button"
                    className={classes}
                    aria-label={name}
                    aria-current={selected && isoDate(selected) === date ? "date" : undefined}
                    data-date={dataDates ? date : undefined}
                    onClick={() => onPick(day)}
                  >
                    {formatDay(day)}
                  </button>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

import { useMemo } from "react";
import type { Occurrence, ViewSettings } from "./api.ts";
import { datesOf } from "./all-day.ts";
import { addDaysToIso, dateOn, formatDate, formatYear, yearOf } from "./dates.ts";
import { MonthTable } from "./MonthTable.tsx";

interface Props {
  year: number;
  settings: ViewSettings;
  now: Date;
  occurrences: Occurrence[];
  onOpenDay(date: Date): void;
}

/** Twelve small months; days with events are marked, and a day opens the day view. */
export function YearView({ year, settings, now, occurrences, onOpenDay }: Props) {
  const counts = useMemo(() => {
    const out = new Map<string, number>();
    for (const o of occurrences) {
      // Every day the occurrence touches, so a trip marks each of its days.
      const { from, until } = datesOf(o);
      for (let key = from; key <= until; key = addDaysToIso(key, 1)) {
        out.set(key, (out.get(key) ?? 0) + 1);
      }
    }
    return out;
  }, [occurrences]);

  return (
    <div className="year" data-view tabIndex={-1} aria-label={formatYear(dateOn(year, 0, 1))} role="region">
      {Array.from({ length: 12 }, (_, m) => {
        const month = dateOn(year, m, 1);
        return (
          <section
            key={m}
            className="year-month"
            aria-labelledby={`year-month-${m}`}
            data-current={yearOf(now) === year && now.getTime() >= month.getTime() && now.getTime() < dateOn(year, m + 1, 1).getTime() ? "" : undefined}
          >
            <h2 id={`year-month-${m}`}>{formatDate(month, { month: "long" })}</h2>
            <MonthTable month={month} weekStart={settings.weekStart} today={now} counts={counts} dataDates onPick={onOpenDay} />
          </section>
        );
      })}
    </div>
  );
}

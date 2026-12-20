import { useMemo } from "react";
import type { Occurrence, ViewSettings } from "./api.ts";
import { addDays, isoDate, startOfDay } from "./dates.ts";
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
      const end = new Date(o.end);
      // Every day the occurrence touches, so a trip marks each of its days.
      for (let d = startOfDay(new Date(o.start)); d < end; d = addDays(d, 1)) {
        const key = isoDate(d);
        out.set(key, (out.get(key) ?? 0) + 1);
      }
    }
    return out;
  }, [occurrences]);

  return (
    <div className="year" data-view aria-label={String(year)} role="region">
      {Array.from({ length: 12 }, (_, m) => {
        const month = new Date(year, m, 1);
        return (
          <section key={m} className="year-month" aria-labelledby={`year-month-${m}`}>
            <h2 id={`year-month-${m}`}>{month.toLocaleDateString(undefined, { month: "long" })}</h2>
            <MonthTable month={month} weekStart={settings.weekStart} today={now} counts={counts} dataDates onPick={onOpenDay} />
          </section>
        );
      })}
    </div>
  );
}

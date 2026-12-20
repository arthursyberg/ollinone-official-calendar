import { useEffect, useState } from "react";
import { addMonths, startOfMonth } from "./dates.ts";
import { MonthTable } from "./MonthTable.tsx";

interface Props {
  /** The date shown in the main view; the mini calendar follows it. */
  date: Date;
  weekStart: number;
  today: Date;
  onPick(date: Date): void;
}

/** The sidebar's month: page through months and pick any date. */
export function MiniMonth({ date, weekStart, today, onPick }: Props) {
  const [month, setMonth] = useState(() => startOfMonth(date));
  useEffect(() => setMonth(startOfMonth(date)), [date]);

  return (
    <section className="mini-month" aria-label="Mini calendar">
      <div className="mini-head">
        <h2>{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h2>
        <button type="button" className="icon" aria-label="Show previous month" onClick={() => setMonth(addMonths(month, -1))}>
          ‹
        </button>
        <button type="button" className="icon" aria-label="Show next month" onClick={() => setMonth(addMonths(month, 1))}>
          ›
        </button>
      </div>
      <MonthTable month={month} weekStart={weekStart} selected={date} today={today} onPick={onPick} />
    </section>
  );
}

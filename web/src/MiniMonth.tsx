import { useEffect, useState } from "react";
import { addMonths, formatDate, startOfMonth } from "./dates.ts";
import { t } from "./i18n.ts";
import { Icon } from "./Icon.tsx";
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
    <section className="mini-month" aria-label={t("mini.label")}>
      <div className="mini-head">
        <h2>{formatDate(month, { month: "long", year: "numeric" })}</h2>
        <button type="button" className="icon" aria-label={t("mini.previous")} onClick={() => setMonth(addMonths(month, -1))}>
          <Icon name="chevronLeft" size={16} />
        </button>
        <button type="button" className="icon" aria-label={t("mini.next")} onClick={() => setMonth(addMonths(month, 1))}>
          <Icon name="chevronRight" size={16} />
        </button>
      </div>
      <MonthTable month={month} weekStart={weekStart} selected={date} today={today} onPick={onPick} />
    </section>
  );
}

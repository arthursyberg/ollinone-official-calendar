import type { MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { CalendarInfo, Occurrence, ViewSettings } from "./api.ts";
import { addDays, atMinutes, formatDate, formatTime, isoDate, weekdayName } from "./dates.ts";
import { hhmmMinutes } from "./WeekView.tsx";

/** Events listed in a cell before "+n more". */
const MAX_CHIPS = 3;

interface Props {
  /** The cells, in order: whole weeks, without weekends if the User hides them. */
  days: Date[];
  /** Any day of the month shown; days of other months are dimmed. */
  month: Date;
  settings: ViewSettings;
  now: Date;
  occurrences: Occurrence[];
  calendars: Map<string, CalendarInfo>;
  onOpenDay(date: Date): void;
  onOpen(occurrence: Occurrence): void;
  onCreate(start: Date, end: Date): void;
  /** Starts dragging an event to another day (see eventDrag.ts). */
  onEventPointerDown(e: ReactPointerEvent<HTMLElement>, occurrence: Occurrence): void;
}

/**
 * The month as weeks of day cells, each listing its events. Click a date
 * to open that day, an event to open it, or empty space to create an event
 * at the start of the working day. Drag an event to another day to move it
 * there, keeping its times.
 */
export function MonthView({ days, month, settings, now, occurrences, calendars, onOpenDay, onOpen, onCreate, onEventPointerDown }: Props) {
  const perWeek = settings.showWeekends ? 7 : 5;
  const weeks: Date[][] = [];
  for (let i = 0; i < days.length; i += perWeek) weeks.push(days.slice(i, i + perWeek));
  const sorted = [...occurrences].sort((a, b) => a.start.localeCompare(b.start));

  function createAt(e: MouseEvent, day: Date) {
    if ((e.target as HTMLElement).closest("button")) return;
    const start = hhmmMinutes(settings.workingHours.start);
    onCreate(atMinutes(day, start), atMinutes(day, Math.min(start + 60, 24 * 60)));
  }

  return (
    <div
      className="month"
      role="grid"
      aria-label={month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
      data-view
      style={{ gridTemplateRows: `auto repeat(${weeks.length}, 1fr)` }}
    >
      <div className="month-row" role="row" style={{ gridTemplateColumns: `repeat(${perWeek}, 1fr)` }}>
        {weeks[0]!.map((day) => (
          <div key={day.getDay()} className="month-head" role="columnheader" aria-label={weekdayName(day.getDay())}>
            {weekdayName(day.getDay(), "short")}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        <div key={isoDate(week[0]!)} className="month-row" role="row" style={{ gridTemplateColumns: `repeat(${perWeek}, 1fr)` }}>
          {week.map((day) => {
            const date = isoDate(day);
            const next = addDays(day, 1);
            const events = sorted.filter((o) => new Date(o.start) < next && new Date(o.end) > day);
            const shown = events.length > MAX_CHIPS ? events.slice(0, MAX_CHIPS - 1) : events;
            const classes = ["month-cell", day.getMonth() !== month.getMonth() && "other-month", date === isoDate(now) && "today"];
            return (
              <div key={date} className={classes.filter(Boolean).join(" ")} role="gridcell" data-date={date} onClick={(e) => createAt(e, day)}>
                <button type="button" className="month-date" aria-label={formatDate(day)} onClick={() => onOpenDay(day)}>
                  {day.getDate()}
                </button>
                {shown.map((o) => {
                  const title = o.title || "(No title)";
                  const start = new Date(o.start);
                  const time = start < day ? "" : formatTime(start);
                  return (
                    <button
                      key={o.eventId}
                      type="button"
                      className="chip"
                      aria-label={[title, `${formatTime(start)} – ${formatTime(new Date(o.end))}`, o.location].filter(Boolean).join(", ")}
                      onClick={() => onOpen(o)}
                      onPointerDown={(e) => onEventPointerDown(e, o)}
                    >
                      <span className="swatch" style={{ background: calendars.get(o.calendarId)?.color ?? "#4f6bed" }} aria-hidden />
                      {time && <span className="chip-time">{time}</span>}
                      <span className="chip-title">{title}</span>
                    </button>
                  );
                })}
                {shown.length < events.length && (
                  <button type="button" className="more" onClick={() => onOpenDay(day)}>
                    +{events.length - shown.length} more
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

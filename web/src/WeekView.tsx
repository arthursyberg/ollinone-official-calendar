import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { CalendarInfo, Occurrence } from "./api.ts";
import { allDayBars, isBanner } from "./all-day.ts";
import { addDays, atMinutes, dayOfMonth, formatDate, formatIsoDate, formatTime, isoDate, MINUTES_PER_DAY, minutesInto } from "./dates.ts";
import { layoutDay } from "./layout.ts";

const HOUR_PX = 48;
const SNAP_MINUTES = 15;
const CLICK_MINUTES = 60;
const DRAG_THRESHOLD_PX = 4;

interface Props {
  weekStart: Date;
  occurrences: Occurrence[];
  calendars: Map<string, CalendarInfo>;
  /** The User dragged (or clicked) out a new event's time. */
  onCreate(start: Date, end: Date): void;
  onOpen(occurrence: Occurrence): void;
}

interface Draft {
  date: string;
  anchor: number;
  start: number;
  end: number;
  startY: number;
  moved: boolean;
}

/**
 * Seven day columns of 24 hours. Drag across a column to create an event;
 * click an event to open it. Overlapping events sit side by side.
 */
export function WeekView({ weekStart, occurrences, calendars, onCreate, onOpen }: Props) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const dates = days.map(isoDate);
  // All-day events and timed ones of a day or more go in the all-day row.
  const timed = occurrences.filter((o) => !isBanner(o));
  const bars = allDayBars(occurrences.filter(isBanner), dates);
  const lines = Math.max(1, ...bars.map((b) => b.line + 1));
  const scroller = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);

  useEffect(() => {
    // Start the day at 7:00 rather than midnight.
    if (scroller.current) scroller.current.scrollTop = 7 * HOUR_PX;
  }, []);

  function minutesAt(e: ReactPointerEvent<HTMLElement>, round: (n: number) => number): number {
    const rect = e.currentTarget.getBoundingClientRect();
    const minutes = ((e.clientY - rect.top) / rect.height) * MINUTES_PER_DAY;
    return Math.min(MINUTES_PER_DAY, Math.max(0, round(minutes / SNAP_MINUTES) * SNAP_MINUTES));
  }

  function onPointerDown(e: ReactPointerEvent<HTMLElement>, day: Date) {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-event]")) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const anchor = Math.min(minutesAt(e, Math.floor), MINUTES_PER_DAY - SNAP_MINUTES);
    setDraft({ date: isoDate(day), anchor, start: anchor, end: anchor + SNAP_MINUTES, startY: e.clientY, moved: false });
  }

  function onPointerMove(e: ReactPointerEvent<HTMLElement>) {
    if (!draft) return;
    const at = minutesAt(e, Math.round);
    const moved = draft.moved || Math.abs(e.clientY - draft.startY) > DRAG_THRESHOLD_PX;
    const [start, end] =
      at >= draft.anchor + SNAP_MINUTES ? [draft.anchor, at] : [Math.min(at, draft.anchor), draft.anchor + SNAP_MINUTES];
    setDraft({ ...draft, start, end, moved });
  }

  function onPointerUp(day: Date) {
    if (!draft) return;
    const end = draft.moved ? draft.end : Math.min(MINUTES_PER_DAY, draft.anchor + CLICK_MINUTES);
    setDraft(null);
    onCreate(atMinutes(day, draft.start), atMinutes(day, end));
  }

  return (
    <div className="week" role="grid" aria-label={`Week of ${formatDate(weekStart, { dateStyle: "long" })}`}>
      <div className="week-head" role="row">
        <div className="gutter" />
        {days.map((day) => (
          <div key={isoDate(day)} className="day-head" role="columnheader">
            <span className="weekday">{formatDate(day, { weekday: "short" })}</span>
            <span className="date">{dayOfMonth(day)}</span>
          </div>
        ))}
      </div>
      <div className="all-day" role="row" aria-label="All-day events" style={{ gridTemplateRows: `repeat(${lines}, 22px)` }}>
        <div className="gutter all-day-label" style={{ gridRow: `1 / ${lines + 1}` }}>
          All day
        </div>
        {bars.map(({ occurrence: o, first, last, line, from, until }) => {
          const title = o.title || "(No title)";
          const when = o.allDay
            ? from === until
              ? formatIsoDate(from)
              : `${formatIsoDate(from)} – ${formatIsoDate(until)}`
            : `${formatDate(new Date(o.start), { month: "short", day: "numeric" })} ${formatTime(new Date(o.start))} – ${formatDate(new Date(o.end), { month: "short", day: "numeric" })} ${formatTime(new Date(o.end))}`;
          return (
            <button
              key={o.eventId}
              type="button"
              data-event
              className="all-day-event"
              aria-label={[title, o.allDay ? `all day, ${when}` : when, o.location].filter(Boolean).join(", ")}
              style={{
                gridColumn: `${first + 2} / ${last + 3}`,
                gridRow: line + 1,
                background: calendars.get(o.calendarId)?.color ?? "#4f6bed",
              }}
              onClick={() => onOpen(o)}
            >
              {title}
            </button>
          );
        })}
      </div>
      <div className="week-body" ref={scroller}>
        <div className="week-grid" role="row" style={{ height: 24 * HOUR_PX }}>
          <div className="gutter">
            {Array.from({ length: 23 }, (_, i) => (
              <span key={i} className="hour-label" style={{ top: (i + 1) * HOUR_PX }}>
                {formatTime(atMinutes(weekStart, (i + 1) * 60))}
              </span>
            ))}
          </div>
          {days.map((day) => {
            const date = isoDate(day);
            const segments = timed
              .map((o) => ({ occurrence: o, start: new Date(o.start), end: new Date(o.end) }))
              .filter((s) => s.start < addDays(day, 1) && s.end > day)
              .map((s) => ({ ...s, top: minutesInto(day, s.start), bottom: minutesInto(day, s.end) }));
            return (
              <div
                key={date}
                className="day"
                role="gridcell"
                aria-label={formatDate(day, { weekday: "long", day: "numeric", month: "long" })}
                data-date={date}
                onPointerDown={(e) => onPointerDown(e, day)}
                onPointerMove={onPointerMove}
                onPointerUp={() => onPointerUp(day)}
                onPointerCancel={() => setDraft(null)}
              >
                {layoutDay(segments).map(({ item, column, columns }) => {
                  const o = item.occurrence;
                  const title = o.title || "(No title)";
                  const time = `${formatTime(item.start)} – ${formatTime(item.end)}`;
                  return (
                    <button
                      key={o.eventId}
                      type="button"
                      data-event
                      className="event"
                      aria-label={[title, time, o.location].filter(Boolean).join(", ")}
                      style={{
                        top: pct(item.top),
                        height: pct(Math.max(item.bottom - item.top, SNAP_MINUTES)),
                        left: `${(column / columns) * 100}%`,
                        width: `calc(${100 / columns}% - 2px)`,
                        background: calendars.get(o.calendarId)?.color ?? "#4f6bed",
                      }}
                      onClick={() => onOpen(o)}
                    >
                      <span className="event-title">{title}</span>
                      <span className="event-time">{time}</span>
                    </button>
                  );
                })}
                {draft?.date === date && (
                  <div className="draft" aria-hidden style={{ top: pct(draft.start), height: pct(draft.end - draft.start) }}>
                    {formatTime(atMinutes(day, draft.start))} – {formatTime(atMinutes(day, draft.end))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function pct(minutes: number): string {
  return `${(minutes / MINUTES_PER_DAY) * 100}%`;
}

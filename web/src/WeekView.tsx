import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { canEditOccurrence, invitationNote, kindNote, occurrenceKey, type CalendarInfo, type Occurrence, type ViewSettings } from "./api.ts";
import { allDayBars, isBanner } from "./all-day.ts";
import {
  addDays,
  atMinutes,
  formatDay,
  dayOfWeek,
  formatDate,
  formatIsoDate,
  formatTime,
  formatTimeIn,
  isoDate,
  MINUTES_PER_DAY,
  minutesInto,
  zoneAbbreviation,
} from "./dates.ts";
import { t } from "./i18n.ts";
import { layoutDay } from "./layout.ts";
import type { DragPreview } from "./eventDrag.ts";
import { DayTasks, type TaskProps } from "./TaskItem.tsx";

const HOUR_PX = 52;
/** Events shorter than this show on one line. */
const SHORT_MINUTES = 45;
const FALLBACK_COLOR = "#c4553b";
const SNAP_MINUTES = 15;
const CLICK_MINUTES = 60;
const DRAG_THRESHOLD_PX = 4;
const TOUCH_TAP_SLOP_PX = 8;

interface Props {
  /** The day columns, in order (one for the day view, the week's shown days, or the custom view's). */
  days: Date[];
  /** The grid's accessible name. */
  label: string;
  settings: ViewSettings;
  /** The zone the grid shows: the User's. */
  timeZone: string;
  now: Date;
  occurrences: Occurrence[];
  calendars: Map<string, CalendarInfo>;
  /** The User dragged (or clicked) out a new event's time. */
  onCreate(start: Date, end: Date): void;
  onOpen(occurrence: Occurrence): void;
  /** Tasks show under their day's heading. */
  taskProps?: TaskProps;
  /** Starts dragging an event (see eventDrag.ts); the caller ignores events the User can't edit. */
  onEventPointerDown(e: ReactPointerEvent<HTMLElement>, occurrence: Occurrence): void;
  /** The `occurrenceKey` of an event picked up by touch long press. */
  pickedUp?: string | null;
  /** Preview times while a touch-dragged event is held, so its origin button stays mounted. */
  preview?: DragPreview | null;
}

interface Draft {
  date: string;
  anchor: number;
  start: number;
  end: number;
  startY: number;
  moved: boolean;
}

interface TouchTap {
  pointerId: number;
  day: Date;
  anchor: number;
  x: number;
  y: number;
  moved: boolean;
}

/**
 * Day columns of 24 hours, for the day, week and custom views. Drag across
 * a column to create an event; click an event to open it, drag it to move
 * it, drag its bottom edge to resize it. Overlapping events sit side by
 * side. Time outside the User's working hours is shaded, a line marks the
 * current time, and the User's second time zone gets its own column of
 * hours. All-day events, and timed ones of 24 hours or more, sit in a row
 * of bars above the grid.
 */
export function WeekView({ days, label, settings, timeZone, now, occurrences, calendars, onCreate, onOpen, taskProps, onEventPointerDown, pickedUp, preview }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const touchTap = useRef<TouchTap | null>(null);

  useEffect(() => {
    // Start an hour before the working day rather than at midnight.
    const start = Math.max(0, hhmmMinutes(settings.workingHours.start) - 60);
    if (scroller.current) scroller.current.scrollTop = (start / 60) * HOUR_PX;
  }, [settings.workingHours.start]);

  const second = settings.secondTimeZone;
  const gutters = second ? 2 : 1;
  const columns = { gridTemplateColumns: `repeat(${gutters}, var(--gutter-w, 64px)) repeat(${days.length}, minmax(var(--day-min, 0px), 1fr))` };
  const today = isoDate(now);
  const colorOf = (o: Occurrence) => ({ "--c": calendars.get(o.calendarId)?.color ?? FALLBACK_COLOR }) as CSSProperties;
  const first = days[0]!;
  const hours = Array.from({ length: 23 }, (_, i) => atMinutes(first, (i + 1) * 60));
  // All-day events and timed ones of a day or more go in the all-day row.
  const dayKeys = days.map(isoDate);
  const timed = occurrences.filter((o) => !isBanner(o));
  const banners = occurrences.filter(isBanner);
  const bars = allDayBars(banners, dayKeys);
  const lines = Math.max(1, ...bars.map((b) => b.line + 1));

  function minutesAt(e: ReactPointerEvent<HTMLElement>, round: (n: number) => number): number {
    const rect = e.currentTarget.getBoundingClientRect();
    const minutes = ((e.clientY - rect.top) / rect.height) * MINUTES_PER_DAY;
    return Math.min(MINUTES_PER_DAY, Math.max(0, round(minutes / SNAP_MINUTES) * SNAP_MINUTES));
  }

  function onPointerDown(e: ReactPointerEvent<HTMLElement>, day: Date) {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-event]")) return;
    const anchor = Math.min(minutesAt(e, Math.floor), MINUTES_PER_DAY - SNAP_MINUTES);
    if (e.pointerType === "touch") {
      touchTap.current = { pointerId: e.pointerId, day, anchor, x: e.clientX, y: e.clientY, moved: false };
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft({ date: isoDate(day), anchor, start: anchor, end: anchor + SNAP_MINUTES, startY: e.clientY, moved: false });
  }

  function onPointerMove(e: ReactPointerEvent<HTMLElement>) {
    if (e.pointerType === "touch") {
      const tap = touchTap.current;
      if (tap && tap.pointerId === e.pointerId && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > TOUCH_TAP_SLOP_PX) {
        tap.moved = true;
      }
      return;
    }
    if (!draft) return;
    const at = minutesAt(e, Math.round);
    const moved = draft.moved || Math.abs(e.clientY - draft.startY) > DRAG_THRESHOLD_PX;
    const [start, end] =
      at >= draft.anchor + SNAP_MINUTES ? [draft.anchor, at] : [Math.min(at, draft.anchor), draft.anchor + SNAP_MINUTES];
    setDraft({ ...draft, start, end, moved });
  }

  function onPointerUp(e: ReactPointerEvent<HTMLElement>, day: Date) {
    if (e.pointerType === "touch") {
      const tap = touchTap.current;
      if (!tap || tap.pointerId !== e.pointerId) return;
      touchTap.current = null;
      if (!tap.moved) {
        const end = Math.min(MINUTES_PER_DAY, tap.anchor + CLICK_MINUTES);
        onCreate(atMinutes(tap.day, tap.anchor), atMinutes(tap.day, end));
      }
      return;
    }
    if (!draft) return;
    const end = draft.moved ? draft.end : Math.min(MINUTES_PER_DAY, draft.anchor + CLICK_MINUTES);
    setDraft(null);
    onCreate(atMinutes(day, draft.start), atMinutes(day, end));
  }

  function onPointerCancel(e: ReactPointerEvent<HTMLElement>) {
    if (touchTap.current?.pointerId === e.pointerId) touchTap.current = null;
    setDraft(null);
  }

  return (
    <div className="week" ref={scroller} role="grid" aria-label={label} data-view tabIndex={0}>
      <div className="week-sticky">
        <div className="week-head" role="row" style={columns}>
        {second && <div className="gutter zone">{zoneAbbreviation(first, second)}</div>}
        <div className="gutter zone">{second && zoneAbbreviation(first, timeZone)}</div>
        {days.map((day) => (
          <div
            key={isoDate(day)}
            className="day-head"
            role="columnheader"
            data-today={isoDate(day) === today ? "" : undefined}
            data-past={isoDate(day) < today ? "" : undefined}
          >
            <span className="day-head-line">
              <span className="date">{formatDay(day)}</span>
              <span className="weekday">{formatDate(day, { weekday: "short" })}</span>
            </span>
            {taskProps && <DayTasks date={isoDate(day)} {...taskProps} />}
          </div>
        ))}
      </div>
      <div className="all-day" role="row" aria-label={t("week.allDayRow")} style={{ ...columns, gridTemplateRows: `repeat(${lines}, 24px)` }}>
        <div className="gutter all-day-label" role="rowheader" style={{ gridColumn: `1 / ${gutters + 1}`, gridRow: `1 / ${lines + 1}` }}>
          {t("week.allDayLabel")}
        </div>
        {bars.map(({ occurrence: o, first, last, line, from, until }) => {
          const title = o.busyOnly ? t("event.busy") : o.title || t("event.noTitle");
          const when = o.allDay
            ? t("event.allDayOn", { dates: from === until ? formatIsoDate(from) : t("event.range", { start: formatIsoDate(from), end: formatIsoDate(until) }) })
            : t("event.range", {
                start: `${formatDate(new Date(o.start), { month: "short", day: "numeric" })} ${formatTime(new Date(o.start))}`,
                end: `${formatDate(new Date(o.end), { month: "short", day: "numeric" })} ${formatTime(new Date(o.end))}`,
              });
          const editable = canEditOccurrence(o, calendars);
          // Each bar is a cell of the row, holding the event.
          const place = { gridColumn: `${first + gutters + 1} / ${last + gutters + 2}`, gridRow: line + 1 };
          const color = colorOf(o);
          const barStyle = preview?.key === occurrenceKey(o) ? { ...color, opacity: 0.3 } : color;
          return (
            <div key={occurrenceKey(o)} role="gridcell" className="all-day-cell" style={place}>
              {o.busyOnly ? (
                <div data-event role="img" className="all-day-event busy" aria-label={t("event.busyAt", { when })} style={barStyle}>
                  {t("event.busy")}
                </div>
              ) : (
                <button
                  type="button"
                  data-event
                  data-occurrence-key={editable ? occurrenceKey(o) : undefined}
                  data-picked-up={pickedUp === occurrenceKey(o) ? "" : undefined}
                  aria-describedby={editable ? "event-keys-help" : undefined}
                  className="all-day-event"
                  data-response={o.invitation?.response}
                  data-kind={o.kind}
                  aria-label={[title, when, o.location, kindNote(o), invitationNote(o)].filter(Boolean).join(", ")}
                  style={barStyle}
                  onClick={() => onOpen(o)}
                  onPointerDown={(e) => onEventPointerDown(e, o)}
                >
                  {title}
                </button>
              )}
            </div>
          );
        })}
        {preview &&
          (() => {
            const origBar = bars.find((b) => occurrenceKey(b.occurrence) === preview.key);
            const orig = origBar?.occurrence ?? banners.find((o) => occurrenceKey(o) === preview.key);
            if (!orig) return null;
            const target = allDayBars([{ ...orig, start: preview.start, end: preview.end }], dayKeys)[0];
            if (!target) return null;
            const place = {
              gridColumn: `${target.first + gutters + 1} / ${target.last + gutters + 2}`,
              gridRow: (origBar?.line ?? target.line) + 1,
              pointerEvents: "none" as const,
            };
            return (
              <div className="all-day-cell" aria-hidden="true" style={place}>
                <div className="all-day-event" data-preview data-picked-up style={colorOf(orig)}>
                  {orig.title || t("event.noTitle")}
                </div>
              </div>
            );
          })()}
      </div>
      </div>
      <div className="week-body" role="rowgroup">
        <div className="week-grid" role="row" style={{ ...columns, height: 24 * HOUR_PX, "--hour": `${HOUR_PX}px` } as CSSProperties}>
          {second && (
            <div className="gutter second" role="rowheader" aria-label={second}>
              {hours.map((hour, i) => (
                <span key={i} className="hour-label" style={{ top: (i + 1) * HOUR_PX }}>
                  {formatTimeIn(hour, second)}
                </span>
              ))}
            </div>
          )}
          <div className="gutter" role="rowheader" aria-label={timeZone}>
            {hours.map((hour, i) => (
              <span key={i} className="hour-label" style={{ top: (i + 1) * HOUR_PX }}>
                {formatTime(hour)}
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
                data-date={date}
                data-today={date === today ? "" : undefined}
                data-weekend={dayOfWeek(day) === 0 || dayOfWeek(day) === 6 ? "" : undefined}
                data-time-grid
                onPointerDown={(e) => onPointerDown(e, day)}
                onPointerMove={onPointerMove}
                onPointerUp={(e) => onPointerUp(e, day)}
                onPointerCancel={onPointerCancel}
              >
                {offHours(day, settings).map(([top, bottom]) => (
                  <div key={top} className="off-hours" aria-hidden style={{ top: pct(top), height: pct(bottom - top) }} />
                ))}
                {layoutDay(segments).map(({ item, column, columns, span }) => {
                  const o = item.occurrence;
                  const title = o.title || t("event.noTitle");
                  const time = t("event.range", { start: formatTime(item.start), end: formatTime(item.end) });
                  const editable = canEditOccurrence(o, calendars);
                  const short = item.bottom - item.top < SHORT_MINUTES;
                  const isGhost = preview?.key === occurrenceKey(o);
                  const place = {
                    top: pct(item.top),
                    height: pct(Math.max(item.bottom - item.top, SNAP_MINUTES)),
                    left: `calc(${(column / columns) * 100}% + 2px)`,
                    width: `calc(${(100 * span) / columns}% - ${column + span === columns ? 8 : 4}px)`,
                    ...(isGhost ? { opacity: 0.3 } : {}),
                    ...colorOf(o),
                  };
                  if (o.busyOnly) {
                    // Shared as free/busy, or private: nothing to open.
                    return (
                      <div key={occurrenceKey(o)} data-event role="img" className={short ? "event busy short" : "event busy"} aria-label={t("event.busyAt", { when: time })} style={place}>
                        <span className="event-title">{t("event.busy")}</span>
                        <span className="event-time">{time}</span>
                      </div>
                    );
                  }
                  return (
                    <button
                      key={occurrenceKey(o)}
                      type="button"
                      data-event
                      data-occurrence-key={editable ? occurrenceKey(o) : undefined}
                      data-picked-up={pickedUp === occurrenceKey(o) ? "" : undefined}
                      aria-describedby={editable ? "event-keys-help" : undefined}
                      className={short ? "event short" : "event"}
                      data-response={o.invitation?.response}
                      data-kind={o.kind}
                      aria-label={[title, time, o.location, kindNote(o), invitationNote(o)].filter(Boolean).join(", ")}
                      style={place}
                      onClick={() => onOpen(o)}
                      onPointerDown={(e) => onEventPointerDown(e, o)}
                    >
                      <span className="event-title">{title}</span>{" "}
                      <span className="event-time">{short ? formatTime(item.start) : time}</span>
                      {o.location && <> <span className="event-where">{o.location}</span></>}
                      {item.end <= addDays(day, 1) && editable && (
                        <span className="resize-handle" data-resize aria-hidden="true" />
                      )}
                    </button>
                  );
                })}
                {today === date && <div className="now-line" aria-hidden style={{ top: pct(minutesInto(day, now)) }} />}
                {preview &&
                  (() => {
                    const orig = timed.find((o) => occurrenceKey(o) === preview.key);
                    if (!orig) return null;
                    const pStart = new Date(preview.start);
                    const pEnd = new Date(preview.end);
                    if (!(pStart < addDays(day, 1) && pEnd > day)) return null;
                    const top = minutesInto(day, pStart);
                    const bottom = minutesInto(day, pEnd);
                    return (
                      <div
                        className={bottom - top < SHORT_MINUTES ? "event short" : "event"}
                        data-preview
                        data-picked-up
                        aria-hidden="true"
                        style={{
                          top: pct(top),
                          height: pct(Math.max(bottom - top, SNAP_MINUTES)),
                          left: "2px",
                          width: "calc(100% - 8px)",
                          ...colorOf(orig),
                        }}
                      >
                        <span className="event-title">{orig.title || t("event.noTitle")}</span>{" "}
                        <span className="event-time">{t("event.range", { start: formatTime(pStart), end: formatTime(pEnd) })}</span>
                      </div>
                    );
                  })()}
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

/** The spans of `day` (minutes from midnight) outside the User's working hours. */
function offHours(day: Date, settings: ViewSettings): [number, number][] {
  if (!settings.workingHours.days.includes(dayOfWeek(day))) return [[0, MINUTES_PER_DAY]];
  const start = hhmmMinutes(settings.workingHours.start);
  const end = hhmmMinutes(settings.workingHours.end);
  return ([[0, start], [end, MINUTES_PER_DAY]] as [number, number][]).filter(([top, bottom]) => bottom > top);
}

export function hhmmMinutes(value: string): number {
  const [h, m] = value.split(":").map(Number);
  return h! * 60 + m!;
}

function pct(minutes: number): string {
  return `${(minutes / MINUTES_PER_DAY) * 100}%`;
}

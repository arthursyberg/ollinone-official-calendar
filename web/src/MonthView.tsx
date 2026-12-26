import type { CSSProperties, MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { canEditOccurrence, invitationNote, kindNote, occurrenceKey, type CalendarInfo, type Occurrence, type ViewSettings } from "./api.ts";
import { byStart, occursOn } from "./all-day.ts";
import { atMinutes, dayOfWeek, formatDate, formatDay, formatTime, isoDate, monthOf, weekdayName } from "./dates.ts";
import { t } from "./i18n.ts";
import type { DragPreview } from "./eventDrag.ts";
import { DayTasks, type TaskProps } from "./TaskItem.tsx";
import { hhmmMinutes } from "./WeekView.tsx";

/** Events listed in a cell before "+n more". */
const MAX_CHIPS = 4;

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
  /** Tasks show at the top of their day's cell, besides the events. */
  taskProps?: TaskProps;
  /** Starts dragging an event to another day (see eventDrag.ts). */
  onEventPointerDown(e: ReactPointerEvent<HTMLElement>, occurrence: Occurrence): void;
  /** The `occurrenceKey` of an event picked up by touch long press. */
  pickedUp?: string | null;
  /** Preview times while a touch-dragged event is held, so its origin button stays mounted. */
  preview?: DragPreview | null;
}

/**
 * The month as weeks of day cells, each listing its events. Click a date
 * to open that day, an event to open it, or empty space to create an event
 * at the start of the working day. Drag an event to another day to move it
 * there, keeping its times.
 */
export function MonthView({ days, month, settings, now, occurrences, calendars, onOpenDay, onOpen, onCreate, taskProps, onEventPointerDown, pickedUp, preview }: Props) {
  const perWeek = settings.showWeekends ? 7 : 5;
  const weeks: Date[][] = [];
  for (let i = 0; i < days.length; i += perWeek) weeks.push(days.slice(i, i + perWeek));
  const sorted = [...occurrences].sort(byStart);

  function createAt(e: MouseEvent, day: Date) {
    if ((e.target as HTMLElement).closest("button, input")) return;
    const start = hhmmMinutes(settings.workingHours.start);
    onCreate(atMinutes(day, start), atMinutes(day, Math.min(start + 60, 24 * 60)));
  }

  return (
    <div
      className="month"
      role="grid"
      aria-label={formatDate(month, { month: "long", year: "numeric" })}
      data-view
      tabIndex={-1}
      style={{ gridTemplateRows: `auto repeat(${weeks.length}, 1fr)` }}
    >
      <div className="month-row" role="row" style={{ gridTemplateColumns: `repeat(${perWeek}, minmax(0, 1fr))` }}>
        {weeks[0]!.map((day) => (
          <div key={dayOfWeek(day)} className="month-head" role="columnheader" aria-label={weekdayName(dayOfWeek(day))}>
            {weekdayName(dayOfWeek(day), "short")}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        <div key={isoDate(week[0]!)} className="month-row" role="row" style={{ gridTemplateColumns: `repeat(${perWeek}, minmax(0, 1fr))` }}>
          {week.map((day) => {
            const date = isoDate(day);
            const events = sorted.filter((o) => occursOn(o, day));
            const shown = events.length > MAX_CHIPS ? events.slice(0, MAX_CHIPS - 1) : events;
            const classes = ["month-cell", monthOf(day) !== monthOf(month) && "other-month", date === isoDate(now) && "today"];
            return (
              <div
                key={date}
                className={classes.filter(Boolean).join(" ")}
                role="gridcell"
                data-date={date}
                data-weekend={dayOfWeek(day) === 0 || dayOfWeek(day) === 6 ? "" : undefined}
                onClick={(e) => createAt(e, day)}
              >
                <button type="button" className="month-date" aria-label={formatDate(day)} onClick={() => onOpenDay(day)}>
                  {formatDay(day)}
                </button>
                {taskProps && <DayTasks date={date} {...taskProps} />}
                {shown.map((o) => {
                  const title = o.title || t("event.noTitle");
                  const editable = canEditOccurrence(o, calendars);
                  const start = new Date(o.start);
                  const time = o.allDay || start < day ? "" : formatTime(start);
                  const when = o.allDay ? t("event.allDayLower") : t("event.range", { start: formatTime(start), end: formatTime(new Date(o.end)) });
                  const banner = o.allDay || new Date(o.end).getTime() - start.getTime() >= 24 * 60 * 60 * 1000;
                  return (
                    <button
                      key={occurrenceKey(o)}
                      type="button"
                      className={banner ? "chip all-day-chip" : "chip"}
                      style={{ "--c": calendars.get(o.calendarId)?.color ?? "#c4553b" } as CSSProperties}
                      data-occurrence-key={editable ? occurrenceKey(o) : undefined}
                      data-picked-up={pickedUp === occurrenceKey(o) ? "" : undefined}
                      aria-describedby={editable ? "event-keys-help" : undefined}
                      data-response={o.invitation?.response}
                      data-kind={o.kind}
                      aria-label={[title, when, o.location, kindNote(o), invitationNote(o)].filter(Boolean).join(", ")}
                      onClick={() => onOpen(o)}
                      onPointerDown={(e) => onEventPointerDown(e, o)}
                    >
                      {!banner && <span className="swatch" aria-hidden />}
                      {/* Title first, as its name reads; the time shows before it (CSS order). */}
                      <span className="chip-title">{title}</span>{" "}
                      {time && !banner && <span className="chip-time">{time}</span>}
                    </button>
                  );
                })}
                {shown.length < events.length && (
                  <button type="button" className="more" onClick={() => onOpenDay(day)}>
                    {t("month.more", { count: events.length - shown.length })}
                  </button>
                )}
                {preview &&
                  (() => {
                    const orig = sorted.find((o) => occurrenceKey(o) === preview.key);
                    if (!orig || !occursOn({ ...orig, start: preview.start, end: preview.end }, day)) return null;
                    return (
                      <div
                        className="chip"
                        data-preview
                        data-picked-up
                        aria-hidden="true"
                        style={{ "--c": calendars.get(orig.calendarId)?.color ?? "#c4553b" } as CSSProperties}
                      >
                        <span className="swatch" aria-hidden />
                        <span className="chip-title">{orig.title || t("event.noTitle")}</span>
                      </div>
                    );
                  })()}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

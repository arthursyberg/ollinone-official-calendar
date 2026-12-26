import type { CSSProperties } from "react";
import { invitationNote, kindNote, occurrenceKey, type CalendarInfo, type Occurrence, type Task } from "./api.ts";
import { byStart, occursOn } from "./all-day.ts";
import { addDays, formatDate, formatTime, isoDate } from "./dates.ts";
import { t } from "./i18n.ts";
import { tasksOn, TaskItem, type TaskProps } from "./TaskItem.tsx";

interface Props {
  /** The first day and the day after the last. */
  start: Date;
  end: Date;
  /** Today is marked. */
  now: Date;
  occurrences: Occurrence[];
  calendars: Map<string, CalendarInfo>;
  onOpen(occurrence: Occurrence): void;
  /** Tasks are listed first on their day. */
  taskProps?: TaskProps;
}

/** The events and tasks of a run of days as a list, grouped by day; days without either are left out. */
export function AgendaView({ start, end, now, occurrences, calendars, onOpen, taskProps }: Props) {
  const sorted = [...occurrences].sort(byStart);
  const days: { day: Date; events: Occurrence[]; tasks: Task[] }[] = [];
  for (let day = start; day < end; day = addDays(day, 1)) {
    const events = sorted.filter((o) => occursOn(o, day));
    const tasks = taskProps ? tasksOn(taskProps.tasks, isoDate(day)) : [];
    if (events.length > 0 || tasks.length > 0) days.push({ day, events, tasks });
  }

  return (
    <div className="agenda" data-view tabIndex={-1}>
      {days.length === 0 && <p className="empty">{t("agenda.empty")}</p>}
      {days.map(({ day, events, tasks }) => (
        <section
          key={isoDate(day)}
          className="agenda-day"
          aria-labelledby={`agenda-${isoDate(day)}`}
          data-today={isoDate(day) === isoDate(now) ? "" : undefined}
        >
          <h2 id={`agenda-${isoDate(day)}`} aria-label={formatDate(day, { weekday: "long", day: "numeric", month: "long" })}>
            <span aria-hidden>{formatDate(day, { weekday: "long" })}</span>
            <span className="big" aria-hidden>
              {formatDate(day, { day: "numeric", month: "short" })}
            </span>
          </h2>
          <ul>
            {taskProps &&
              tasks.map((task) => (
                <li key={task.id}>
                  <TaskItem task={task} onToggle={taskProps.onToggle} onOpen={taskProps.onOpen} className="agenda-task" />
                </li>
              ))}
            {events.map((o) => {
              const title = o.title || t("event.noTitle");
              const time = o.allDay ? t("event.allDay") : t("event.range", { start: formatTime(new Date(o.start)), end: formatTime(new Date(o.end)) });
              return (
                <li key={occurrenceKey(o)}>
                  <button
                    type="button"
                    className="agenda-event"
                    style={{ "--c": calendars.get(o.calendarId)?.color ?? "#c4553b" } as CSSProperties}
                    data-response={o.invitation?.response}
                    data-kind={o.kind}
                    aria-label={[title, time, o.location, kindNote(o), invitationNote(o)].filter(Boolean).join(", ")}
                    onClick={() => onOpen(o)}
                  >
                    <span className="swatch" aria-hidden />
                    <span className="agenda-title">{title}</span>{" "}
                    <span className="agenda-time">{time}</span>{" "}
                    {o.location && <span className="agenda-location">{o.location}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

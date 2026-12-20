import { occurrenceKey, type CalendarInfo, type Occurrence } from "./api.ts";
import { byStart, occursOn } from "./all-day.ts";
import { addDays, formatDate, formatTime, isoDate } from "./dates.ts";

interface Props {
  /** The first day and the day after the last. */
  start: Date;
  end: Date;
  occurrences: Occurrence[];
  calendars: Map<string, CalendarInfo>;
  onOpen(occurrence: Occurrence): void;
}

/** The events of a run of days as a list, grouped by day; days without events are left out. */
export function AgendaView({ start, end, occurrences, calendars, onOpen }: Props) {
  const sorted = [...occurrences].sort(byStart);
  const days: { day: Date; events: Occurrence[] }[] = [];
  for (let day = start; day < end; day = addDays(day, 1)) {
    const events = sorted.filter((o) => occursOn(o, day));
    if (events.length > 0) days.push({ day, events });
  }

  return (
    <div className="agenda" data-view>
      {days.length === 0 && <p className="empty">Nothing planned for these days.</p>}
      {days.map(({ day, events }) => (
        <section key={isoDate(day)} className="agenda-day" aria-labelledby={`agenda-${isoDate(day)}`}>
          <h2 id={`agenda-${isoDate(day)}`}>{formatDate(day, { weekday: "long", day: "numeric", month: "long" })}</h2>
          <ul>
            {events.map((o) => {
              const title = o.title || "(No title)";
              const time = o.allDay ? "All day" : `${formatTime(new Date(o.start))} – ${formatTime(new Date(o.end))}`;
              return (
                <li key={occurrenceKey(o)}>
                  <button type="button" className="agenda-event" aria-label={[title, time, o.location].filter(Boolean).join(", ")} onClick={() => onOpen(o)}>
                    <span className="swatch" style={{ background: calendars.get(o.calendarId)?.color ?? "#4f6bed" }} aria-hidden />
                    <span className="agenda-time">{time}</span>
                    <span className="agenda-title">{title}</span>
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

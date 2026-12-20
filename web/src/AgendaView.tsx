import type { CalendarInfo, Occurrence } from "./api.ts";
import { addDays, formatTime, isoDate } from "./dates.ts";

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
  const sorted = [...occurrences].sort((a, b) => a.start.localeCompare(b.start));
  const days: { day: Date; events: Occurrence[] }[] = [];
  for (let day = start; day < end; day = addDays(day, 1)) {
    const next = addDays(day, 1);
    const events = sorted.filter((o) => new Date(o.start) < next && new Date(o.end) > day);
    if (events.length > 0) days.push({ day, events });
  }

  return (
    <div className="agenda" data-view>
      {days.length === 0 && <p className="empty">Nothing planned for these days.</p>}
      {days.map(({ day, events }) => (
        <section key={isoDate(day)} className="agenda-day" aria-labelledby={`agenda-${isoDate(day)}`}>
          <h2 id={`agenda-${isoDate(day)}`}>{day.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</h2>
          <ul>
            {events.map((o) => {
              const title = o.title || "(No title)";
              const time = `${formatTime(new Date(o.start))} – ${formatTime(new Date(o.end))}`;
              return (
                <li key={o.eventId}>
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

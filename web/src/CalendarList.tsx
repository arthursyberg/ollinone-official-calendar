import { personName, type CalendarInfo } from "./api.ts";

interface Props {
  /** In the User's order. */
  calendars: CalendarInfo[];
  onToggle(calendar: CalendarInfo, shown: boolean): void;
  /** Moves the calendar one place up (-1) or down (+1). */
  onMove(calendar: CalendarInfo, by: -1 | 1): void;
  onSettings(calendar: CalendarInfo): void;
  onNew(): void;
}

/** The sidebar's calendars: tick to show or hide, move up and down, open settings. */
export function CalendarList({ calendars, onToggle, onMove, onSettings, onNew }: Props) {
  return (
    <nav className="calendar-list" aria-label="Calendars">
      <h2>My calendars</h2>
      <ul>
        {calendars.map((cal, i) => (
          <li key={cal.id}>
            <label className="calendar-toggle" title={cal.description || undefined}>
              <input
                type="checkbox"
                aria-label={cal.name}
                checked={!cal.hidden}
                onChange={(e) => onToggle(cal, e.target.checked)}
                style={{ accentColor: cal.color }}
              />
              <span className="swatch" style={{ background: cal.color }} aria-hidden="true" />
              <span className="calendar-name">{cal.name}</span>
              {cal.role !== "owner" && <span className="calendar-owner">{personName(cal.owner)}</span>}
            </label>
            <span className="calendar-actions">
              <button type="button" className="icon" aria-label={`Move ${cal.name} up`} disabled={i === 0} onClick={() => onMove(cal, -1)}>
                ↑
              </button>
              <button
                type="button"
                className="icon"
                aria-label={`Move ${cal.name} down`}
                disabled={i === calendars.length - 1}
                onClick={() => onMove(cal, 1)}
              >
                ↓
              </button>
              <button type="button" className="icon" aria-label={`Settings for ${cal.name}`} onClick={() => onSettings(cal)}>
                ⋯
              </button>
            </span>
          </li>
        ))}
      </ul>
      <button type="button" onClick={onNew}>
        New calendar
      </button>
    </nav>
  );
}

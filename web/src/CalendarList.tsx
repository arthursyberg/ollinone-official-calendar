import type { CSSProperties } from "react";
import { personName, type CalendarInfo } from "./api.ts";
import { Avatar } from "./Avatar.tsx";
import { Icon } from "./Icon.tsx";
import { t } from "./i18n.ts";

interface Props {
  /** In the User's order. */
  calendars: CalendarInfo[];
  onToggle(calendar: CalendarInfo, shown: boolean): void;
  /** Moves the calendar one place up (-1) or down (+1). */
  onMove(calendar: CalendarInfo, by: -1 | 1): void;
  onSettings(calendar: CalendarInfo): void;
  onNew(): void;
}

/**
 * The sidebar's calendars, the User's own first and then those others in
 * the household share with them (with whose they are): tick to show or
 * hide, move up and down, open settings. Moving keeps the User's one order
 * across both groups.
 */
export function CalendarList({ calendars, onToggle, onMove, onSettings, onNew }: Props) {
  const own = calendars.filter((c) => c.role === "owner");
  const shared = calendars.filter((c) => c.role !== "owner");

  const row = (cal: CalendarInfo) => {
    const i = calendars.indexOf(cal);
    return (
      <li key={cal.id} className="calendar-row" style={{ "--c": cal.color } as CSSProperties}>
        <label className="calendar-toggle">
          <input type="checkbox" aria-label={cal.name} checked={!cal.hidden} onChange={(e) => onToggle(cal, e.target.checked)} />
          <span className="calendar-label">
            <span className="calendar-name">{cal.name}</span>
            {cal.description && <span className="calendar-description">{cal.description}</span>}
            {cal.role !== "owner" && (
              <span className="calendar-owner">
                <Avatar name={personName(cal.owner)} size="small" />
                <span>{t("calendars.sharedBy", { name: personName(cal.owner) })}</span>
              </span>
            )}
          </span>
        </label>
        <span className="calendar-actions">
          <button type="button" className="icon small" aria-label={t("calendars.moveUp", { name: cal.name })} disabled={i === 0} onClick={() => onMove(cal, -1)}>
            <Icon name="arrowUp" size={14} />
          </button>
          <button
            type="button"
            className="icon small"
            aria-label={t("calendars.moveDown", { name: cal.name })}
            disabled={i === calendars.length - 1}
            onClick={() => onMove(cal, 1)}
          >
            <Icon name="arrowDown" size={14} />
          </button>
          <button type="button" className="icon small" aria-label={t("calendars.settingsFor", { name: cal.name })} onClick={() => onSettings(cal)}>
            <Icon name="more" size={16} />
          </button>
        </span>
      </li>
    );
  };

  return (
    <nav className="side-section calendar-list" aria-label={t("calendars.label")}>
      <div className="side-head">
        <h2>{t("calendars.heading")}</h2>
        <button type="button" className="icon" aria-label={t("calendars.new")} title={t("calendars.new")} onClick={onNew}>
          <Icon name="plus" size={16} />
        </button>
      </div>
      <ul className="side-list">{own.map(row)}</ul>
      {shared.length > 0 && (
        <>
          <div className="side-head" style={{ marginTop: 10 }}>
            <h2>{t("calendars.shared")}</h2>
          </div>
          <ul className="side-list">{shared.map(row)}</ul>
        </>
      )}
    </nav>
  );
}

import type { ReminderAlert } from "./api.ts";
import { formatDate, formatTime } from "./dates.ts";
import { t } from "./i18n.ts";

interface Props {
  alerts: ReminderAlert[];
  /** Opens the reminded event (its day). */
  onOpen(alert: ReminderAlert): void;
  onDismiss(alert: ReminderAlert): void;
}

const DAY: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" };

/** In-page alerts for reminders that came due while Calendar is open (the live updates stream's `reminder`). */
export function ReminderAlerts({ alerts, onOpen, onDismiss }: Props) {
  if (alerts.length === 0) return null;
  return (
    <section className="reminder-alerts" aria-label={t("alerts.label")}>
      {alerts.map((alert) => (
        <div key={alert.tag} className="reminder-alert" role="alert">
          <strong>{alert.title || t("event.noTitle")}</strong>
          <span>{when(alert)}</span>
          {alert.location && <span>{alert.location}</span>}
          <div className="actions">
            <button type="button" onClick={() => onOpen(alert)}>
              {t("alerts.open")}
            </button>
            <button type="button" onClick={() => onDismiss(alert)}>
              {t("alerts.dismiss")}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

/** When the reminded occurrence happens, in the User's zone and the browser's locale. */
function when(alert: ReminderAlert): string {
  const start = new Date(alert.start);
  if (alert.allDay) return t("alerts.allDay", { date: formatDate(start, DAY) });
  return t("alerts.when", { date: formatDate(start, DAY), start: formatTime(start), end: formatTime(new Date(alert.end)) });
}

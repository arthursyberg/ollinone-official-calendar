import type { ReminderAlert } from "./api.ts";
import { t } from "./i18n.ts";

interface Props {
  alerts: ReminderAlert[];
  /** Opens the reminded event (its day). */
  onOpen(alert: ReminderAlert): void;
  onDismiss(alert: ReminderAlert): void;
}

/** In-page alerts for reminders that came due while Calendar is open (the live updates stream's `reminder`). */
export function ReminderAlerts({ alerts, onOpen, onDismiss }: Props) {
  if (alerts.length === 0) return null;
  return (
    <section className="reminder-alerts" aria-label={t("alerts.label")}>
      {alerts.map((alert) => (
        <div key={alert.tag} className="reminder-alert" role="alert">
          <strong>{alert.title}</strong>
          <span>{alert.body}</span>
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

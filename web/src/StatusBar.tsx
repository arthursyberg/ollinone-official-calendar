import { t } from "./i18n.ts";

interface Props {
  message: string | null;
  /** Offered while there's a change to undo. */
  onUndo?(): void;
  onDismiss(): void;
}

/** A bar at the bottom saying what just happened, with Undo. Stays until dismissed or replaced. */
export function StatusBar({ message, onUndo, onDismiss }: Props) {
  return (
    <div className="status-bar" role="status" hidden={!message}>
      {message && (
        <>
          <span>{message}</span>
          {onUndo && (
            <button type="button" onClick={onUndo}>
              {t("status.undo")}
            </button>
          )}
          <button type="button" aria-label={t("status.dismiss")} onClick={onDismiss}>
            ×
          </button>
        </>
      )}
    </div>
  );
}

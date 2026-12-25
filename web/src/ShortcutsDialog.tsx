import { useEffect, useId, useRef } from "react";
import { t, type MessageKey } from "./i18n.ts";

/** The keys App.tsx handles (see `SHORTCUTS` there), grouped for the list. */
const GROUPS: { title: MessageKey; items: { keys: string[]; label: MessageKey }[] }[] = [
  {
    title: "shortcuts.views",
    items: [
      { keys: ["D"], label: "shortcuts.dayView" },
      { keys: ["W"], label: "shortcuts.weekView" },
      { keys: ["M"], label: "shortcuts.monthView" },
      { keys: ["Y"], label: "shortcuts.yearView" },
      { keys: ["A"], label: "shortcuts.agenda" },
      { keys: ["X"], label: "shortcuts.customView" },
    ],
  },
  {
    title: "shortcuts.navigation",
    items: [
      { keys: ["T"], label: "shortcuts.today" },
      { keys: ["J", "N"], label: "shortcuts.next" },
      { keys: ["K", "P"], label: "shortcuts.previous" },
    ],
  },
  {
    title: "shortcuts.actions",
    items: [
      { keys: ["C"], label: "shortcuts.newEvent" },
      { keys: [t("shortcuts.ctrlZ")], label: "shortcuts.undo" },
      { keys: ["?"], label: "shortcuts.list" },
    ],
  },
  {
    title: "shortcuts.events",
    items: [
      { keys: [t("key.enter")], label: "shortcuts.open" },
      { keys: ["↑", "↓"], label: "shortcuts.moveTime" },
      { keys: ["←", "→"], label: "shortcuts.moveDay" },
      { keys: [t("key.shiftWith", { key: "↑" }), t("key.shiftWith", { key: "↓" })], label: "shortcuts.resize" },
    ],
  },
];

/** The list of keyboard shortcuts (the ? key, or the header's ? button). */
export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  return (
    <dialog ref={dialog} className="calendar-dialog shortcuts-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <div className="dialog-body">
      <h2 id={titleId}>{t("shortcuts.title")}</h2>
      {GROUPS.map((group) => (
        <section key={group.title} aria-labelledby={`${titleId}-${group.title}`}>
          <h3 id={`${titleId}-${group.title}`}>{t(group.title)}</h3>
          <dl>
            {group.items.map((item) => (
              <div key={item.label} style={{ display: "contents" }}>
                <dt>
                  {item.keys.map((key, i) => (
                    <span key={key}>
                      {i > 0 && " "}
                      <kbd>{key}</kbd>
                    </span>
                  ))}
                </dt>
                <dd>{t(item.label)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <div className="actions">
        <span className="spacer" />
        <button type="button" onClick={onClose} autoFocus>
          {t("dialog.close")}
        </button>
      </div>
      </div>
    </dialog>
  );
}

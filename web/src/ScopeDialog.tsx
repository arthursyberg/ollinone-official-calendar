import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Scope } from "./api.ts";
import { t } from "./i18n.ts";

interface Props {
  action: "edit" | "delete";
  /** Offer "This event" (not when the change is to the rule itself). */
  allowThis: boolean;
  onChoose(scope: Scope): void;
  onCancel(): void;
}

/** Named by `scope.<scope>` in the catalog. */
const CHOICES: Scope[] = ["this", "following", "all"];

/** Asks which occurrences of a repeating event a change or delete means. */
export function ScopeDialog({ action, allowThis, onChoose, onCancel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const choices = CHOICES.filter((c) => allowThis || c !== "this");
  const [scope, setScope] = useState<Scope>(choices[0]!);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    onChoose(scope);
  }

  return (
    <dialog ref={dialog} className="scope-dialog" aria-labelledby={titleId} onCancel={onCancel}>
      <form onSubmit={submit}>
        <h2 id={titleId}>{action === "edit" ? t("scope.editTitle") : t("scope.deleteTitle")}</h2>
        <div role="radiogroup" aria-labelledby={titleId} className="choices">
          {choices.map((c) => (
            <label key={c} className="check">
              <input type="radio" name="scope" value={c} checked={scope === c} onChange={() => setScope(c)} />
              {t(`scope.${c}`)}
            </label>
          ))}
        </div>
        <div className="actions">
          <span className="spacer" />
          <button type="button" onClick={onCancel}>
            {t("dialog.cancel")}
          </button>
          <button type="submit" className="primary" autoFocus>
            {t("scope.ok")}
          </button>
        </div>
      </form>
    </dialog>
  );
}

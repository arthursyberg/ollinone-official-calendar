import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Scope } from "./api.ts";

interface Props {
  action: "edit" | "delete";
  /** Offer "This event" (not when the change is to the rule itself). */
  allowThis: boolean;
  onChoose(scope: Scope): void;
  onCancel(): void;
}

const CHOICES: { scope: Scope; label: string }[] = [
  { scope: "this", label: "This event" },
  { scope: "following", label: "This and following events" },
  { scope: "all", label: "All events" },
];

/** Asks which occurrences of a repeating event a change or delete means. */
export function ScopeDialog({ action, allowThis, onChoose, onCancel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const choices = CHOICES.filter((c) => allowThis || c.scope !== "this");
  const [scope, setScope] = useState<Scope>(choices[0]!.scope);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    onChoose(scope);
  }

  return (
    <dialog ref={dialog} className="event-dialog scope-dialog" aria-labelledby={titleId} onCancel={onCancel}>
      <form onSubmit={submit}>
        <h2 id={titleId}>{action === "edit" ? "Edit repeating event" : "Delete repeating event"}</h2>
        <div role="radiogroup" aria-labelledby={titleId}>
          {choices.map((c) => (
            <label key={c.scope} className="check">
              <input type="radio" name="scope" value={c.scope} checked={scope === c.scope} onChange={() => setScope(c.scope)} />
              {c.label}
            </label>
          ))}
        </div>
        <div className="actions">
          <span className="spacer" />
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" autoFocus>
            OK
          </button>
        </div>
      </form>
    </dialog>
  );
}

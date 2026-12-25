import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { api, type QuickAddDraft } from "./api.ts";
import { addDaysToIso, formatDate, formatIsoDate, formatTime, toLocalInput } from "./dates.ts";
import { Icon } from "./Icon.tsx";
import { t } from "./i18n.ts";
import { describeRule } from "./recurrence.ts";

/** How long typing must pause before the preview is fetched. */
const PREVIEW_DELAY_MS = 250;

interface Props {
  /** Creates the event the draft describes; rejects to keep the text. */
  onAdd(draft: QuickAddDraft): Promise<void>;
  /** Opens the draft in the full event dialog. */
  onMore(draft: QuickAddDraft): void;
}

/**
 * Quick add: one line of plain language ("Lunch with Ana Fri 1pm at
 * Luigi's"), read by the server as the User types and previewed below the
 * field. Enter or Add creates it; More options opens it in the event
 * dialog; Escape clears it.
 */
export function QuickAdd({ onAdd, onMore }: Props) {
  const [text, setText] = useState("");
  /** The preview, and the text it was read from. */
  const [preview, setPreview] = useState<{ text: string; draft: QuickAddDraft } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const previewId = useId();

  useEffect(() => {
    const wanted = text.trim();
    const version = ++latest.current;
    if (wanted === "") {
      setPreview(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const draft = await api.quickAdd(wanted);
        if (version === latest.current) setPreview({ text: wanted, draft });
      } catch {
        if (version === latest.current) setPreview(null);
      }
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);

  /** The draft for the text as it is now (read again if the preview is behind). */
  async function current(): Promise<QuickAddDraft | null> {
    const wanted = text.trim();
    if (wanted === "") return null;
    if (preview?.text === wanted) return preview.draft;
    return api.quickAdd(wanted);
  }

  function clear() {
    setText("");
    setPreview(null);
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const draft = await current();
      if (!draft) return;
      await onAdd(draft);
      clear();
    } catch {
      setError(t("quickAdd.addFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function more() {
    try {
      const draft = await current();
      if (!draft) return;
      onMore(draft);
      clear();
    } catch {
      setError(t("quickAdd.readFailed"));
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") clear();
  }

  const shown = text.trim() !== "" ? preview?.draft : undefined;
  return (
    <form className="quick-add" onSubmit={submit}>
      <div className="quick-add-field">
        <Icon name="sparkle" size={16} />
        <input
        type="text"
        aria-label={t("quickAdd.label")}
        placeholder={t("quickAdd.placeholder")}
        value={text}
        maxLength={500}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        aria-describedby={shown ? previewId : undefined}
        />
      </div>
      {(shown || error) && (
        <div className="quick-add-preview" role="region" aria-label={t("quickAdd.preview")} id={previewId}>
          {shown && <DraftSummary draft={shown} />}
          {error && <p role="alert">{error}</p>}
          <div className="buttons">
            <button type="button" className="ghost" disabled={busy || !shown} onClick={more}>
              {t("quickAdd.more")}
            </button>
            <button type="submit" className="primary" disabled={busy || !shown}>
              {t("quickAdd.add")}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}

function DraftSummary({ draft }: { draft: QuickAddDraft }) {
  const named = draft.guests;
  return (
    <dl>
      <dt>{t("dialog.title")}</dt>
      <dd>{draft.title || t("event.noTitle")}</dd>
      <dt>{t("quickAdd.when")}</dt>
      <dd>{when(draft)}</dd>
      {draft.location && (
        <>
          <dt>{t("quickAdd.where")}</dt>
          <dd>{draft.location}</dd>
        </>
      )}
      {draft.rrule && (
        <>
          <dt>{t("quickAdd.repeats")}</dt>
          <dd>{describeRule(draft.rrule, startDate(draft))}</dd>
        </>
      )}
      {named.length > 0 && (
        <>
          <dt>{t("quickAdd.guests")}</dt>
          <dd>
            <ul>
              {named.map((g) => (
                <li key={g.name}>{g.username ?? t("quickAdd.notOnCalendar", { name: g.name })}</li>
              ))}
            </ul>
          </dd>
        </>
      )}
    </dl>
  );
}

/** The draft's start date `YYYY-MM-DD` on the User's clock. */
function startDate(draft: QuickAddDraft): string {
  return draft.allDay ? draft.start : toLocalInput(new Date(draft.start), draft.timeZone).slice(0, 10);
}

/** "Fri, Jun 19, 1:00 PM – 2:00 PM", "Thu, Dec 24 – Sat, Dec 26 (all day)". */
function when(draft: QuickAddDraft): string {
  if (draft.allDay) {
    const last = addDaysToIso(draft.end, -1);
    return t("quickAdd.allDay", { dates: last === draft.start ? formatIsoDate(draft.start) : t("event.range", { start: formatIsoDate(draft.start), end: formatIsoDate(last) }) });
  }
  const start = new Date(draft.start);
  const end = new Date(draft.end);
  const day = (d: Date) => formatDate(d, { weekday: "short", month: "short", day: "numeric" });
  const endText = day(end) === day(start) ? formatTime(end) : t("search.when", { date: day(end), time: formatTime(end) });
  return t("event.range", { start: t("search.when", { date: day(start), time: formatTime(start) }), end: endText });
}

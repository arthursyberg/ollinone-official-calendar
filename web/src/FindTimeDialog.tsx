import { useEffect, useId, useRef, useState, type SyntheticEvent } from "react";
import { api, type FreeBusyAnswer, type PersonFreeBusy } from "./api.ts";
import { addDays, addDaysToIso, formatDate, formatTime, fromLocalInput } from "./dates.ts";
import { Icon } from "./Icon.tsx";
import { t } from "./i18n.ts";

interface Props {
  /** The guests (and organizer), by username; the signed-in User always comes too. */
  usernames: string[];
  /** The day to show first, `YYYY-MM-DD` in the User's zone. */
  date: string;
  /** The event's length: suggestions are this long. */
  minutes: number;
  onPick(start: Date, end: Date): void;
  onClose(): void;
}

/** Pixels per hour of the free/busy columns. */
const HOUR_PX = 24;

/**
 * Find a time: one day of everyone's busy times side by side (each
 * person's working hours tinted, in their own zone), and the slots that
 * suit everyone; picking one hands it back. Opens over the event dialog.
 */
export function FindTimeDialog({ usernames, date: firstDate, minutes, onPick, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const hintId = useId();
  const [date, setDate] = useState(firstDate);
  const [answer, setAnswer] = useState<FreeBusyAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const dayStart = fromLocalInput(`${date}T00:00`)!;
  const dayEnd = addDays(dayStart, 1);
  const key = usernames.join(",");

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  useEffect(() => {
    let current = true;
    setAnswer(null);
    setFailed(false);
    api.freeBusy(usernames, dayStart, dayEnd, minutes).then(
      (a) => current && setAnswer(a),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
    // dayStart and dayEnd follow `date`, usernames `key`.
  }, [key, date, minutes]);

  useEffect(() => {
    // Start the columns at 07:00.
    if (answer && scroller.current) scroller.current.scrollTop = 7 * HOUR_PX;
  }, [answer]);

  /** Our own handlers only: the event dialog underneath mustn't close too. */
  function close(e: SyntheticEvent) {
    e.stopPropagation();
    onClose();
  }

  const total = dayEnd.getTime() - dayStart.getTime();
  const height = (total / 3_600_000) * HOUR_PX;
  const place = (start: Date, end: Date) => {
    const from = Math.max(0, start.getTime() - dayStart.getTime());
    const to = Math.min(total, end.getTime() - dayStart.getTime());
    return { top: (from / total) * height, height: Math.max(2, ((to - from) / total) * height) };
  };
  const hours = Array.from({ length: Math.round(total / 3_600_000) }, (_, i) => new Date(dayStart.getTime() + i * 3_600_000));

  return (
    <dialog ref={dialog} className="find-time-dialog" aria-labelledby={titleId} aria-describedby={hintId} onCancel={close} onClose={close}>
      <div className="dialog-body">
      <h2 id={titleId}>{t("findTime.title")}</h2>
      <div className="find-time-nav">
        <button type="button" className="icon" aria-label={t("findTime.previousDay")} onClick={() => setDate(addDaysToIso(date, -1))}>
          <Icon name="chevronLeft" />
        </button>
        <span className="find-time-date" aria-live="polite">
          {formatDate(dayStart, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
        </span>
        <button type="button" className="icon" aria-label={t("findTime.nextDay")} onClick={() => setDate(addDaysToIso(date, 1))}>
          <Icon name="chevronRight" />
        </button>
      </div>
      <p className="hint" id={hintId}>
        {t("findTime.hint")}
      </p>
      {failed && (
        <p className="error" role="alert">
          {t("findTime.failed")}
        </p>
      )}
      {!answer && !failed && <p className="hint">{t("findTime.loading")}</p>}
      {answer && (
        <>
          <div className="find-time-grid" role="group" aria-label={t("findTime.people")}>
            <div className="find-time-heads">
              <span className="find-time-gutter" />
              {answer.people.map((p) => (
                <span key={p.sub} className="find-time-head">
                  {p.username}
                </span>
              ))}
            </div>
            <div className="find-time-body" ref={scroller} tabIndex={0}>
              <div className="find-time-gutter" style={{ height }} aria-hidden>
                {hours.map((h, i) => (
                  <span key={i} style={{ top: i * HOUR_PX }}>
                    {formatTime(h)}
                  </span>
                ))}
              </div>
              {answer.people.map((p) => (
                <PersonColumn key={p.sub} person={p} date={date} dayStart={dayStart} dayEnd={dayEnd} height={height} place={place} />
              ))}
            </div>
          </div>
          <h3>{t("findTime.suggestions")}</h3>
          {answer.suggestions.length === 0 ? (
            <p className="hint">{t("findTime.none")}</p>
          ) : (
            <ul className="find-time-suggestions" aria-label={t("findTime.suggestions")}>
              {answer.suggestions.map((s) => (
                <li key={s.start}>
                  <button type="button" onClick={() => onPick(new Date(s.start), new Date(s.end))}>
                    {t("findTime.slot", { start: formatTime(new Date(s.start)), end: formatTime(new Date(s.end)) })}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="actions">
        <span className="spacer" />
        <button type="button" onClick={onClose}>
          {t("dialog.cancel")}
        </button>
      </div>
      </div>
    </dialog>
  );
}

function PersonColumn({
  person,
  date,
  dayStart,
  dayEnd,
  height,
  place,
}: {
  person: PersonFreeBusy;
  date: string;
  dayStart: Date;
  dayEnd: Date;
  height: number;
  place(start: Date, end: Date): { top: number; height: number };
}) {
  if (person.hidden || !person.busy) {
    return (
      <div className="find-time-column hidden-fb" style={{ height }}>
        <p>{t("findTime.hidden", { username: person.username })}</p>
      </div>
    );
  }
  const work = workingStretches(person, date, dayStart, dayEnd);
  return (
    <div className="find-time-column" style={{ height }}>
      {work.map((w, i) => (
        <div key={i} className="find-time-work" aria-hidden style={place(w.start, w.end)} />
      ))}
      {person.busy.length === 0 ? (
        <p className="find-time-free">{t("findTime.free")}</p>
      ) : (
        <ul aria-label={t("findTime.busyList", { username: person.username })}>
          {person.busy.map((b) => {
            const start = new Date(b.start);
            const end = new Date(b.end);
            return (
              <li key={b.start} className="find-time-busy" style={place(start, end)}>
                {t("findTime.busy", { start: formatTime(start), end: formatTime(end) })}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The person's working hours (on their own zone's clock) that fall within the shown day. */
function workingStretches(person: PersonFreeBusy, date: string, dayStart: Date, dayEnd: Date): { start: Date; end: Date }[] {
  const hours = person.workingHours;
  const zone = person.timeZone;
  if (!hours || !zone) return [];
  const out: { start: Date; end: Date }[] = [];
  // Their working days that may overlap our day: the day before to the day after.
  for (let d = -1; d <= 1; d++) {
    const day = addDaysToIso(date, d);
    if (!hours.days.includes(new Date(`${day}T00:00:00Z`).getUTCDay())) continue;
    const start = fromLocalInput(`${day}T${hours.start}`, zone);
    const end = hours.end === "24:00" ? fromLocalInput(`${addDaysToIso(day, 1)}T00:00`, zone) : fromLocalInput(`${day}T${hours.end}`, zone);
    if (!start || !end || end <= dayStart || start >= dayEnd) continue;
    out.push({ start, end });
  }
  return out;
}

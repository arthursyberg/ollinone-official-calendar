import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { api, personName, responseName, type CalendarEvent, type CalendarInfo, type GuestResponse } from "./api.ts";
import { addDaysToIso, currentTimeZone, formatDate, formatIsoDate, formatTime, fromLocalInput, toLocalInput } from "./dates.ts";
import { describeProposal, GuestsSection } from "./GuestsSection.tsx";
import { Icon } from "./Icon.tsx";
import { t } from "./i18n.ts";
import { describeRule } from "./recurrence.ts";
import { useAction } from "./useAction.ts";

const LONG: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" };

const ANSWERS: Exclude<GuestResponse, "needsAction">[] = ["accepted", "declined", "tentative"];

interface Props {
  event: CalendarEvent;
  calendar: CalendarInfo | undefined;
  onClose(): void;
  /** Something the User did here changed what their views show (an answer, hiding it). */
  onChanged?(): void;
  /** The signed-in User's sub (their own proposal). */
  me?: string;
}

/**
 * An event the User may read but not change: a viewer of a shared
 * calendar, or a guest (who answers yes, no or maybe, hides a declined
 * invitation, proposes a new time and, if the organizer allows, invites
 * others).
 */
export function EventDetails({ event, calendar, onClose, onChanged, me }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const answerId = useId();
  const start = new Date(event.start);
  const end = new Date(event.end);
  const [invitation, setInvitation] = useState(event.invitation);
  const [proposal, setProposal] = useState(event.guests.find((g) => g.sub === me)?.proposal ?? null);
  const [proposing, setProposing] = useState(false);
  const { busy, message: error, run } = useAction({ rethrow: false, onSuccess: () => onChanged?.() });

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  const answer = (response: Exclude<GuestResponse, "needsAction">) =>
    run(async () => setInvitation(await api.respond(event.id, { response })), t("invitation.answerFailed"));

  const hide = () =>
    run(async () => {
      await api.respond(event.id, { hidden: true });
      onClose();
    }, t("invitation.removeFailed"));

  const withdraw = () =>
    run(async () => {
      await api.withdrawProposal(event.id);
      setProposal(null);
    }, t("invitation.withdrawFailed"));

  return (
    <dialog
      ref={dialog}
      className="event-details"
      aria-labelledby={titleId}
      onCancel={onClose}
      onClose={onClose}
      style={{ "--c": calendar?.color ?? "#c4553b" } as CSSProperties}
    >
      <div className="dialog-body">
      <button type="button" className="icon dialog-close" aria-label={t("dialog.close")} onClick={onClose} autoFocus>
        <Icon name="close" />
      </button>
      <div className="details-title">
        <span className="swatch" aria-hidden />
        <h2 id={titleId}>{event.title || t("event.noTitle")}</h2>
      </div>
      <p className="details-line">
        <Icon name="clock" />
        {event.allDay
          ? t("eventDetails.allDay", { dates: event.end > addDaysToIso(event.start, 1) ? t("event.range", { start: formatIsoDate(event.start, LONG), end: formatIsoDate(addDaysToIso(event.end, -1), LONG) }) : formatIsoDate(event.start, LONG) })
          : t("eventDetails.timed", { date: formatDate(start, LONG), start: formatTime(start), end: formatTime(end) })}
      </p>
      {event.rrule && (
        <p className="details-line">
          <Icon name="repeat" />
          {describeRule(event.rrule, event.start.slice(0, 10))}
        </p>
      )}
      {event.location && (
        <p className="details-line">
          <Icon name="pin" />
          {event.location}
        </p>
      )}
      {event.description && (
        <p className="details-line description">
          <Icon name="notes" />
          <span>{event.description}</span>
        </p>
      )}
      {invitation && (
        <>
          <p className="hint">{t("invitation.organizer", { name: personName(event.organizer) })}</p>
          <div className="rsvp">
            <span id={answerId}>{t("invitation.going")}</span>
            <div role="group" aria-labelledby={answerId}>
              {ANSWERS.map((response) => (
                <button key={response} type="button" aria-pressed={invitation.response === response} disabled={busy} onClick={() => answer(response)}>
                  {responseName(response)}
                </button>
              ))}
            </div>
            {invitation.response === "declined" && (
              <button type="button" disabled={busy} onClick={hide}>
                {t("invitation.removeFromCalendar")}
              </button>
            )}
          </div>
          {proposal && !proposing && (
            <p className="proposal">
              {t("invitation.youProposed", { when: describeProposal(proposal, event.allDay) })}{" "}
              <button type="button" disabled={busy} onClick={withdraw}>
                {t("invitation.withdraw")}
              </button>
            </p>
          )}
          {proposing ? (
            <ProposeForm
              event={event}
              busy={busy}
              onCancel={() => setProposing(false)}
              onSend={(times) =>
                run(async () => {
                  const guest = await api.propose(event.id, { ...times, ...(event.originalStart ? { occurrence: event.originalStart } : {}) });
                  setProposal(guest.proposal);
                  setProposing(false);
                }, t("invitation.proposeFailed"))
              }
            />
          ) : (
            <button type="button" disabled={busy} onClick={() => setProposing(true)}>
              {t("invitation.propose")}
            </button>
          )}
        </>
      )}
      {(event.guests.length > 0 || (invitation && event.guestPermissions.invite)) && (
        <GuestsSection event={event} canInvite={Boolean(invitation) && event.guestPermissions.invite} manage={false} />
      )}
      <p className="meta">{t("dialog.createdBy", { name: personName(event.createdBy) })}</p>
      {calendar && !invitation && (
        <p className="meta">
          {t("eventDetails.calendar", { calendar: calendar.name, owner: personName(calendar.owner), showAs: event.showAs === "free" ? t("eventDialog.free") : t("eventDialog.busy") })}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      </div>
    </dialog>
  );
}

/** Picking a new time to propose: dates for an all-day event, times in the User's zone otherwise. */
function ProposeForm({
  event,
  busy,
  onSend,
  onCancel,
}: {
  event: CalendarEvent;
  busy: boolean;
  onSend(times: { start: string; end: string }): void;
  onCancel(): void;
}) {
  const zone = currentTimeZone();
  const [start, setStart] = useState(event.allDay ? event.start : toLocalInput(new Date(event.start), zone));
  const [end, setEnd] = useState(event.allDay ? addDaysToIso(event.end, -1) : toLocalInput(new Date(event.end), zone));
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (event.allDay) {
      if (end < start) return setError(t("invitation.endBeforeStart"));
      return onSend({ start, end: addDaysToIso(end, 1) });
    }
    const startAt = fromLocalInput(start, zone);
    const endAt = fromLocalInput(end, zone);
    if (!startAt || !endAt || endAt <= startAt) return setError(t("invitation.endBeforeStart"));
    onSend({ start: startAt.toISOString(), end: endAt.toISOString() });
  }

  return (
    <form className="propose" onSubmit={submit} aria-label={t("invitation.propose")}>
      <div className="row">
        <label>
          {t("invitation.newStart")}
          <input type={event.allDay ? "date" : "datetime-local"} value={start} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label>
          {t("invitation.newEnd")}
          <input type={event.allDay ? "date" : "datetime-local"} value={end} onChange={(e) => setEnd(e.target.value)} required />
        </label>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <span className="spacer" />
        <button type="button" onClick={onCancel} disabled={busy}>
          {t("dialog.cancel")}
        </button>
        <button type="submit" className="primary" disabled={busy}>
          {t("invitation.sendProposal")}
        </button>
      </div>
    </form>
  );
}

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api, personName, type CalendarEvent, type CalendarInfo, type GuestResponse } from "./api.ts";
import { addDaysToIso, currentTimeZone, formatDate, formatIsoDate, formatTime, fromLocalInput, toLocalInput } from "./dates.ts";
import { describeProposal, GuestsSection } from "./GuestsSection.tsx";
import { describeRule } from "./recurrence.ts";

const LONG: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" };

const ANSWERS: [Exclude<GuestResponse, "needsAction">, string][] = [
  ["accepted", "Yes"],
  ["declined", "No"],
  ["tentative", "Maybe"],
];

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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  async function run(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged?.();
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const answer = (response: Exclude<GuestResponse, "needsAction">) =>
    run(async () => setInvitation(await api.respond(event.id, { response })), "Couldn't save your answer. Try again.");

  const hide = () =>
    run(async () => {
      await api.respond(event.id, { hidden: true });
      onClose();
    }, "Couldn't remove it. Try again.");

  const withdraw = () =>
    run(async () => {
      await api.withdrawProposal(event.id);
      setProposal(null);
    }, "Couldn't withdraw the proposal. Try again.");

  return (
    <dialog ref={dialog} className="event-dialog event-details" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <h2 id={titleId}>{event.title || "(No title)"}</h2>
      <p>
        {event.allDay
          ? `All day, ${formatIsoDate(event.start, LONG)}${event.end > addDaysToIso(event.start, 1) ? ` – ${formatIsoDate(addDaysToIso(event.end, -1), LONG)}` : ""}`
          : `${formatDate(start, LONG)}, ${formatTime(start)} – ${formatTime(end)}`}
      </p>
      {event.rrule && <p>{describeRule(event.rrule, event.start.slice(0, 10))}</p>}
      {event.location && <p>{event.location}</p>}
      {event.description && <p className="description">{event.description}</p>}
      {invitation && (
        <>
          <p className="hint">Organizer: {personName(event.organizer)}</p>
          <div className="rsvp">
            <span id={answerId}>Going?</span>
            <div role="group" aria-labelledby={answerId}>
              {ANSWERS.map(([response, label]) => (
                <button key={response} type="button" aria-pressed={invitation.response === response} disabled={busy} onClick={() => answer(response)}>
                  {label}
                </button>
              ))}
            </div>
            {invitation.response === "declined" && (
              <button type="button" disabled={busy} onClick={hide}>
                Remove from my calendar
              </button>
            )}
          </div>
          {proposal && !proposing && (
            <p className="proposal">
              You proposed {describeProposal(proposal, event.allDay)}{" "}
              <button type="button" disabled={busy} onClick={withdraw}>
                Withdraw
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
                }, "Couldn't send the proposal. Try again.")
              }
            />
          ) : (
            <button type="button" disabled={busy} onClick={() => setProposing(true)}>
              Propose a new time
            </button>
          )}
        </>
      )}
      {(event.guests.length > 0 || (invitation && event.guestPermissions.invite)) && (
        <GuestsSection event={event} canInvite={Boolean(invitation) && event.guestPermissions.invite} manage={false} />
      )}
      <p className="hint">Created by {personName(event.createdBy)}</p>
      {calendar && !invitation && (
        <p className="hint">
          {calendar.name} ({personName(calendar.owner)}) · {event.showAs === "free" ? "Free" : "Busy"}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <span className="spacer" />
        <button type="button" onClick={onClose} autoFocus>
          Close
        </button>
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
      if (end < start) return setError("The new time must end after it starts.");
      return onSend({ start, end: addDaysToIso(end, 1) });
    }
    const startAt = fromLocalInput(start, zone);
    const endAt = fromLocalInput(end, zone);
    if (!startAt || !endAt || endAt <= startAt) return setError("The new time must end after it starts.");
    onSend({ start: startAt.toISOString(), end: endAt.toISOString() });
  }

  return (
    <form className="propose" onSubmit={submit} aria-label="Propose a new time">
      <div className="row">
        <label>
          New start
          <input type={event.allDay ? "date" : "datetime-local"} value={start} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label>
          New end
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
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy}>
          Send proposal
        </button>
      </div>
    </form>
  );
}

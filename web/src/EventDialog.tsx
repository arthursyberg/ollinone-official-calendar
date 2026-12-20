import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { ApiError, personName, type CalendarEvent, type CalendarInfo, type EventInput, type GuestPermissions, type ShowAs, type Visibility } from "./api.ts";
import { GuestsSection } from "./GuestsSection.tsx";
import { addDaysToIso, fromLocalInput, timeZones, toLocalInput } from "./dates.ts";
import { repeatFromRule, ruleFromRepeat } from "./recurrence.ts";
import { RepeatFields } from "./RepeatFields.tsx";

/**
 * A new event runs `start`-`end` (all day: midnights of its first and last
 * dates) with `draft`'s other fields (quick add), or an event is edited.
 */
export type DialogTarget = { kind: "new"; start: Date; end: Date; draft?: EventInput } | { kind: "edit"; event: CalendarEvent };

interface Props {
  target: DialogTarget;
  /** Where new events are written: the User's zone. */
  timeZone: string;
  /** The calendars the event can be put in (those the User can edit), in the User's order. */
  calendars: CalendarInfo[];
  /** Saves the fields; rejects with an ApiError to keep the dialog open. */
  onSave(fields: EventInput): Promise<void>;
  onDelete?(): Promise<void>;
  /** Copies the saved event (not unsaved changes in the dialog). */
  onDuplicate?(): Promise<void>;
  onClose(): void;
  /** The signed-in User's sub: an event someone else created says who. */
  me?: string;
  /**
   * The User is a guest the organizer lets change the event: no calendar
   * choice or guest permissions, and guests only as a guest sees them.
   */
  guestMode?: boolean;
  /** A guest's proposed time was accepted from the dialog: the event moved. */
  onEventMoved?(): void;
}

/**
 * Creates or edits one event: title, time (all-day dates, or a start and an
 * end each in its own zone), calendar, location, description, busy/free,
 * visibility. All-day dates are shown last day included; the API's end is
 * the day after.
 */
export function EventDialog({ target, timeZone, calendars, onSave, onDelete, onDuplicate, onClose, me, guestMode = false, onEventMoved }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const initial = target.kind === "edit" ? target.event : null;
  const draft = target.kind === "new" ? target.draft : undefined;
  const [title, setTitle] = useState(initial?.title ?? draft?.title ?? "");
  const [allDay, setAllDay] = useState(initial?.allDay ?? draft?.allDay ?? false);
  const [startZone, setStartZone] = useState(initial?.timeZone ?? timeZone);
  const [endZone, setEndZone] = useState(initial?.endTimeZone ?? timeZone);
  const [start, setStart] = useState(() => {
    if (!initial) return toLocalInput((target as { start: Date }).start, startZone);
    return initial.allDay ? `${initial.start}T09:00` : toLocalInput(new Date(initial.start), initial.timeZone);
  });
  const [end, setEnd] = useState(() => {
    if (!initial) return toLocalInput((target as { end: Date }).end, endZone);
    return initial.allDay ? `${addDaysToIso(initial.end, -1)}T10:00` : toLocalInput(new Date(initial.end), initial.endTimeZone);
  });
  const [calendarId, setCalendarId] = useState(initial?.calendarId ?? calendars.find((c) => c.isDefault)?.id ?? calendars[0]?.id ?? "");
  const [location, setLocation] = useState(initial?.location ?? draft?.location ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [showAs, setShowAs] = useState<ShowAs>(initial?.showAs ?? "busy");
  const [visibility, setVisibility] = useState<Visibility>(initial?.visibility ?? "default");
  const [repeat, setRepeat] = useState(() => repeatFromRule(initial?.rrule ?? draft?.rrule ?? null, start.slice(0, 10)));
  // An untouched rule is sent back as it came, so an edit doesn't rewrite it.
  const [repeatTouched, setRepeatTouched] = useState(false);
  /** Usernames to invite when a new event is saved. */
  const [pendingGuests, setPendingGuests] = useState<string[]>(draft?.guests ?? []);
  const [permissions, setPermissions] = useState<GuestPermissions>(initial?.guestPermissions ?? { seeGuests: true, invite: true, modify: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const zones = useMemo(() => timeZones(timeZone, startZone, endZone), [timeZone, startZone, endZone]);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);

  /** The times as the API wants them, or an error for the User. */
  function times(): EventInput | string {
    if (allDay) {
      const first = start.slice(0, 10);
      const last = end.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(first) || !/^\d{4}-\d{2}-\d{2}$/.test(last)) return "Enter a start and an end.";
      if (last < first) return "The event must end after it starts.";
      return { allDay: true, start: first, end: addDaysToIso(last, 1), timeZone: startZone, endTimeZone: endZone };
    }
    const startAt = fromLocalInput(start, startZone);
    const endAt = fromLocalInput(end, endZone);
    if (!startAt || !endAt) return "Enter a start and an end.";
    if (endAt <= startAt) return "The event must end after it starts.";
    return { allDay: false, start: startAt.toISOString(), end: endAt.toISOString(), timeZone: startZone, endTimeZone: endZone };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const when = times();
    if (typeof when === "string") return setError(when);
    setBusy(true);
    setError(null);
    try {
      const rrule = repeatTouched || !initial ? ruleFromRepeat(repeat, start.slice(0, 10)) : initial.rrule;
      await onSave({
        title,
        ...when,
        ...(calendarId && !guestMode ? { calendarId } : {}),
        location,
        description,
        showAs,
        visibility,
        rrule,
        ...(guestMode ? {} : { guestPermissions: permissions }),
        ...(initial ? {} : { guests: pendingGuests }),
      });
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "invalid_event" ? "Check the event's details and how it repeats." : "Couldn't save. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!onDelete) return;
    setBusy(true);
    try {
      // Resolves without closing the dialog when the User cancels (which occurrences?).
      await onDelete();
    } catch {
      setError("Couldn't delete. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function duplicate() {
    if (!onDuplicate) return;
    setBusy(true);
    try {
      await onDuplicate();
    } catch {
      setError("Couldn't duplicate. Try again.");
      setBusy(false);
    }
  }

  // All-day inputs show the date part of the same state, so switching keeps the dates.
  const dateOf = (value: string) => value.slice(0, 10);
  const withDate = (value: string, date: string) => `${date}${value.slice(10) || "T09:00"}`;

  return (
    <dialog ref={dialog} className="event-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id={titleId}>{target.kind === "new" ? "New event" : "Edit event"}</h2>
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={1000} autoFocus placeholder="(No title)" />
        </label>
        <label className="check">
          <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
          All day
        </label>
        {allDay ? (
          <div className="row">
            <label>
              Start
              <input type="date" value={dateOf(start)} onChange={(e) => setStart(withDate(start, e.target.value))} required />
            </label>
            <label>
              End
              <input type="date" value={dateOf(end)} onChange={(e) => setEnd(withDate(end, e.target.value))} required />
            </label>
          </div>
        ) : (
          <>
            <div className="row">
              <label>
                Start
                <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
              </label>
              <div className="field">
                <span aria-hidden>Time zone</span>
                <ZoneSelect label="Time zone" zones={zones} value={startZone} onChange={(zone) => {
                  // Moving the start's zone moves the end's along, unless the end has its own.
                  if (endZone === startZone) setEndZone(zone);
                  setStartZone(zone);
                }} />
              </div>
            </div>
            <div className="row">
              <label>
                End
                <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required />
              </label>
              <div className="field">
                <span aria-hidden>End time zone</span>
                <ZoneSelect label="End time zone" zones={zones} value={endZone} onChange={setEndZone} />
              </div>
            </div>
          </>
        )}
        <RepeatFields
          repeat={repeat}
          start={start.slice(0, 10)}
          onChange={(next) => {
            setRepeat(next);
            setRepeatTouched(true);
          }}
        />
        {!guestMode && (
          <label>
            Calendar
            <select value={calendarId} onChange={(e) => setCalendarId(e.target.value)}>
              {calendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Location
          <input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={1000} />
        </label>
        <label>
          Description
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={20000} rows={4} />
        </label>
        <div className="row">
          <label>
            Show as
            <select value={showAs} onChange={(e) => setShowAs(e.target.value as ShowAs)}>
              <option value="busy">Busy</option>
              <option value="free">Free</option>
            </select>
          </label>
          <label>
            Visibility
            <select value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>
              <option value="default">Default</option>
              <option value="public">Public</option>
              <option value="private">Private</option>
            </select>
          </label>
        </div>
        <GuestsSection
          event={initial}
          pending={pendingGuests}
          onPendingChange={setPendingGuests}
          canInvite={!guestMode || permissions.invite}
          manage={!guestMode}
          onEventMoved={onEventMoved}
        />
        {!guestMode && (
          <fieldset className="guest-permissions">
            <legend>Guests can</legend>
            {(
              [
                ["modify", "Change the event"],
                ["invite", "Invite others"],
                ["seeGuests", "See the guest list"],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="check">
                <input type="checkbox" checked={permissions[key]} onChange={(e) => setPermissions({ ...permissions, [key]: e.target.checked })} />
                {label}
              </label>
            ))}
          </fieldset>
        )}
        {initial?.invitation && <p className="hint">Organizer: {personName(initial.organizer)}</p>}
        {initial && initial.createdBy?.sub !== me && <p className="hint">Created by {personName(initial.createdBy)}</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {onDelete && (
            <button type="button" className="danger" onClick={remove} disabled={busy}>
              Delete
            </button>
          )}
          {onDuplicate && (
            <button type="button" onClick={duplicate} disabled={busy}>
              Duplicate
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </dialog>
  );
}

/** A picker of IANA zones. */
export function ZoneSelect({ zones, value, onChange, label }: { zones: string[]; value: string; onChange(zone: string): void; label?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      {zones.map((zone) => (
        <option key={zone} value={zone}>
          {zone.replace(/_/g, " ")}
        </option>
      ))}
    </select>
  );
}

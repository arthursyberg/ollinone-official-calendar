import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { ApiError, personName, type CalendarEvent, type CalendarInfo, type EventInput, type EventKind, type GuestPermissions, type ShowAs, type Visibility } from "./api.ts";
import { FindTimeDialog } from "./FindTimeDialog.tsx";
import { GuestsSection } from "./GuestsSection.tsx";
import { addDaysToIso, fromLocalInput, timeZones, toLocalInput } from "./dates.ts";
import { t } from "./i18n.ts";
import { repeatFromRule, ruleFromRepeat } from "./recurrence.ts";
import { Icon } from "./Icon.tsx";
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
  /**
   * Saves the fields; rejects with an ApiError to keep the dialog open.
   * Resolves with the saved event's id (a split series: the new one).
   */
  onSave(fields: EventInput): Promise<string | void>;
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
  const [kind, setKind] = useState<EventKind>(initial?.kind ?? "event");
  const [declineMessage, setDeclineMessage] = useState(initial?.declineMessage ?? "");
  const [repeat, setRepeat] = useState(() => repeatFromRule(initial?.rrule ?? draft?.rrule ?? null, start.slice(0, 10)));
  // An untouched rule is sent back as it came, so an edit doesn't rewrite it.
  const [repeatTouched, setRepeatTouched] = useState(false);
  /** Usernames to invite when a new event is saved. */
  const [pendingGuests, setPendingGuests] = useState<string[]>(draft?.guests ?? []);
  const [permissions, setPermissions] = useState<GuestPermissions>(initial?.guestPermissions ?? { seeGuests: true, invite: true, modify: false });
  /** Find a time, open over these usernames. */
  const [finding, setFinding] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Out of office and focus time are only for the User's own calendars, and are meetings with nobody.
  const ownCalendar = (calendars.find((c) => c.id === calendarId) ?? (calendarId ? undefined : calendars.find((c) => c.isDefault)))?.role === "owner";
  const canChooseKind = !guestMode && ownCalendar;
  const effectiveKind: EventKind = canChooseKind ? kind : (initial?.kind ?? "event");
  const meeting = effectiveKind === "event";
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
      if (!/^\d{4}-\d{2}-\d{2}$/.test(first) || !/^\d{4}-\d{2}-\d{2}$/.test(last)) return t("eventDialog.needTimes");
      if (last < first) return t("eventDialog.endBeforeStart");
      return { allDay: true, start: first, end: addDaysToIso(last, 1), timeZone: startZone, endTimeZone: endZone };
    }
    const startAt = fromLocalInput(start, startZone);
    const endAt = fromLocalInput(end, endZone);
    if (!startAt || !endAt) return t("eventDialog.needTimes");
    if (endAt <= startAt) return t("eventDialog.endBeforeStart");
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
        showAs: meeting ? showAs : "busy",
        visibility,
        rrule,
        ...(canChooseKind ? { kind, declineMessage } : {}),
        ...(guestMode || !meeting ? {} : { guestPermissions: permissions }),
        ...(initial || !meeting ? {} : { guests: pendingGuests }),
      });
    } catch (err) {
      setError(err instanceof ApiError && err.code === "invalid_event" ? t("eventDialog.invalid") : t("dialog.saveFailed"));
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
      setError(t("dialog.deleteFailed"));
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
      setError(t("eventDialog.duplicateFailed"));
      setBusy(false);
    }
  }

  /** What Find a time starts from: the start's day in the User's zone, and the event's length (an hour if the times don't make sense). */
  function findFrom(): { date: string; minutes: number } {
    const startAt = fromLocalInput(start, startZone);
    const endAt = fromLocalInput(end, endZone);
    const date = startAt ? toLocalInput(startAt, timeZone).slice(0, 10) : start.slice(0, 10);
    const length = startAt && endAt ? Math.round((endAt.getTime() - startAt.getTime()) / 60_000) : 0;
    return { date, minutes: length >= 5 && length <= 24 * 60 ? length : 60 };
  }

  // All-day inputs show the date part of the same state, so switching keeps the dates.
  const dateOf = (value: string) => value.slice(0, 10);
  const withDate = (value: string, date: string) => `${date}${value.slice(10) || "T09:00"}`;

  const calendarColor = calendars.find((c) => c.id === calendarId)?.color ?? "#c4553b";
  const zonesDiffer = startZone !== timeZone || endZone !== timeZone;

  return (
    <dialog ref={dialog} className="event-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose} style={{ "--c": calendarColor } as CSSProperties}>
      <form onSubmit={submit}>
        <h2 id={titleId} className="dialog-eyebrow">
          <span className="swatch" aria-hidden />
          {target.kind === "new" ? t("eventDialog.new") : t("eventDialog.edit")}
        </h2>
        <label>
          <span className="visually-hidden">{t("dialog.title")}</span>
          <input
            className="title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={1000}
            autoFocus
            placeholder={t("eventDialog.addTitle")}
          />
        </label>
        {canChooseKind && (
          <div className="kinds" role="radiogroup" aria-label={t("eventDialog.kind")}>
            {(
              [
                ["event", "calendar"],
                ["outOfOffice", "plane"],
                ["focusTime", "focus"],
              ] as const
            ).map(([value, icon]) => (
              <label key={value}>
                <input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
                <Icon name={icon} size={15} />
                {t(`kind.${value}`)}
              </label>
            ))}
          </div>
        )}

        <div className="field-row">
          <Icon name="clock" />
          <div className="field-body">
            {allDay ? (
              <div className="time-grid">
                <label>
                  {t("eventDialog.start")}
                  <input type="date" value={dateOf(start)} onChange={(e) => setStart(withDate(start, e.target.value))} required />
                </label>
                <label>
                  {t("eventDialog.end")}
                  <input type="date" value={dateOf(end)} onChange={(e) => setEnd(withDate(end, e.target.value))} required />
                </label>
              </div>
            ) : (
              <div className="time-grid">
                <label>
                  {t("eventDialog.start")}
                  <input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
                </label>
                <label>
                  {t("eventDialog.end")}
                  <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required />
                </label>
              </div>
            )}
            <div className="toggles">
              <label className="check">
                <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
                {t("eventDialog.allDay")}
              </label>
              {!allDay && zonesDiffer && (
                <span className="hint">
                  <Icon name="globe" size={14} /> {startZone.replace(/_/g, " ")}
                  {endZone !== startZone ? ` → ${endZone.replace(/_/g, " ")}` : ""}
                </span>
              )}
            </div>
            <RepeatFields
              repeat={repeat}
              start={start.slice(0, 10)}
              onChange={(next) => {
                setRepeat(next);
                setRepeatTouched(true);
              }}
            />
          </div>
        </div>

        {!guestMode && (
          <div className="field-row">
            <Icon name="calendar" />
            <div className="field-body">
              <select aria-label={t("eventDialog.calendar")} value={calendarId} onChange={(e) => setCalendarId(e.target.value)}>
                {calendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div className="field-row">
          <Icon name="pin" />
          <div className="field-body">
            <label>
              <span className="visually-hidden">{t("eventDialog.location")}</span>
              <input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={1000} placeholder={t("eventDialog.addLocation")} />
            </label>
          </div>
        </div>

        {effectiveKind === "outOfOffice" && (
          <div className="field-row">
            <Icon name="plane" />
            <div className="field-body">
              <label>
                {t("eventDialog.declineMessage")}
                <textarea value={declineMessage} onChange={(e) => setDeclineMessage(e.target.value)} maxLength={2000} rows={2} aria-describedby={`${titleId}-decline`} />
              </label>
              <span id={`${titleId}-decline`} className="hint">
                {t("eventDialog.declineHint")}
              </span>
            </div>
          </div>
        )}

        {meeting && (
          <div className="field-row">
            <Icon name="people" />
            <div className="field-body">
              <GuestsSection
                event={initial}
                pending={pendingGuests}
                onPendingChange={setPendingGuests}
                canInvite={!guestMode || permissions.invite}
                manage={!guestMode}
                onEventMoved={onEventMoved}
                onFindTime={allDay ? undefined : setFinding}
              />
            </div>
          </div>
        )}

        <div className="field-row">
          <Icon name="notes" />
          <div className="field-body">
            <label>
              <span className="visually-hidden">{t("dialog.description")}</span>
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={20000} rows={3} placeholder={t("eventDialog.addNotes")} />
            </label>
          </div>
        </div>

        <details className="more-fields" open={zonesDiffer || undefined}>
          <summary>
            <Icon name="chevronDown" size={16} />
            {t("eventDialog.moreOptions")}
          </summary>
          <div className="field-body">
            {!allDay && (
              <div className="row">
                <div className="field">
                  <span aria-hidden>{t("eventDialog.timeZone")}</span>
                  <ZoneSelect
                    label={t("eventDialog.timeZone")}
                    zones={zones}
                    value={startZone}
                    onChange={(zone) => {
                      // Moving the start's zone moves the end's along, unless the end has its own.
                      if (endZone === startZone) setEndZone(zone);
                      setStartZone(zone);
                    }}
                  />
                </div>
                <div className="field">
                  <span aria-hidden>{t("eventDialog.endTimeZone")}</span>
                  <ZoneSelect label={t("eventDialog.endTimeZone")} zones={zones} value={endZone} onChange={setEndZone} />
                </div>
              </div>
            )}
            <div className="row">
              {meeting && (
                <label>
                  {t("eventDialog.showAs")}
                  <select value={showAs} onChange={(e) => setShowAs(e.target.value as ShowAs)}>
                    <option value="busy">{t("eventDialog.busy")}</option>
                    <option value="free">{t("eventDialog.free")}</option>
                  </select>
                </label>
              )}
              <label>
                {t("eventDialog.visibility")}
                <select value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>
                  <option value="default">{t("eventDialog.visibilityDefault")}</option>
                  <option value="public">{t("eventDialog.visibilityPublic")}</option>
                  <option value="private">{t("eventDialog.visibilityPrivate")}</option>
                </select>
              </label>
            </div>
            {!guestMode && meeting && (
              <fieldset className="guest-permissions">
                <legend>{t("guests.permissions")}</legend>
                {(
                  [
                    ["modify", t("guests.canModify")],
                    ["invite", t("guests.canInvite")],
                    ["seeGuests", t("guests.canSeeGuests")],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="check">
                    <input type="checkbox" checked={permissions[key]} onChange={(e) => setPermissions({ ...permissions, [key]: e.target.checked })} />
                    {label}
                  </label>
                ))}
              </fieldset>
            )}
          </div>
        </details>

        {initial?.invitation && <p className="meta">{t("invitation.organizer", { name: personName(initial.organizer) })}</p>}
        {initial && initial.createdBy?.sub !== me && <p className="meta">{t("dialog.createdBy", { name: personName(initial.createdBy) })}</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {onDelete && (
            <button type="button" className="danger" onClick={remove} disabled={busy}>
              <Icon name="trash" size={16} />
              {t("dialog.delete")}
            </button>
          )}
          {onDuplicate && (
            <button type="button" className="ghost" onClick={duplicate} disabled={busy}>
              <Icon name="copy" size={16} />
              {t("eventDialog.duplicate")}
            </button>
          )}
          <span className="spacer" />
          <button type="button" onClick={onClose} disabled={busy}>
            {t("dialog.cancel")}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {t("dialog.save")}
          </button>
        </div>
      </form>
      {finding && (
        <FindTimeDialog
          usernames={[...new Set([...(initial?.organizer ? [initial.organizer.username] : []), ...finding])]}
          {...findFrom()}
          onPick={(from, to) => {
            setStart(toLocalInput(from, startZone));
            setEnd(toLocalInput(to, endZone));
            setFinding(null);
          }}
          onClose={() => setFinding(null)}
        />
      )}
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

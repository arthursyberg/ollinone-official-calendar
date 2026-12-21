import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, type BookingPage, type BookingPageInput, type BookingWindow, type CalendarInfo } from "./api.ts";
import { weekdayName } from "./dates.ts";
import { ZoneSelect } from "./EventDialog.tsx";
import { t } from "./i18n.ts";

export type BookingDialogTarget = { kind: "new" } | { kind: "edit"; page: BookingPage };

interface Props {
  target: BookingDialogTarget;
  /** The User's calendars (busy time is checked in any of them; bookings land in one they can edit). */
  calendars: CalendarInfo[];
  zones: string[];
  timeZone: string;
  /** Saves; rejects with an ApiError to keep the dialog open. */
  onSave(input: BookingPageInput): Promise<void>;
  onDelete?(): Promise<void>;
  /** Resets the link; resolves with the page carrying its new link. */
  onResetLink?(): Promise<BookingPage>;
  onClose(): void;
}

const DURATIONS = [15, 30, 45, 60, 90, 120];
/** Monday first; `Date#getDay` numbers. */
const DAYS = [1, 2, 3, 4, 5, 6, 0];

interface DayRow {
  on: boolean;
  start: string;
  end: string;
}

/**
 * Creates or edits a booking page (src/booking-pages.ts): title,
 * description, lengths, one availability window per weekday, zone,
 * buffers, notice, horizon, calendars, approval and whether it's on. A
 * page made through the API with several windows on one day keeps the
 * others: the form edits the first.
 */
export function BookingPageDialog({ target, calendars, zones, timeZone, onSave, onDelete, onResetLink, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirmRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const confirmId = useId();
  const initial = target.kind === "edit" ? target.page : null;
  const defaultCalendar = calendars.find((c) => c.isDefault);
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [durations, setDurations] = useState<Set<number>>(new Set(initial?.durations ?? [30]));
  const [days, setDays] = useState<Record<number, DayRow>>(() => {
    const rows: Record<number, DayRow> = {};
    for (const d of DAYS) {
      const first = initial?.windows.find((w) => w.day === d);
      rows[d] = first ? { on: true, start: first.start, end: first.end } : { on: !initial && d >= 1 && d <= 5, start: "09:00", end: "17:00" };
    }
    return rows;
  });
  const [zone, setZone] = useState(initial?.timeZone ?? timeZone);
  const [bufferBefore, setBufferBefore] = useState(String(initial?.bufferBefore ?? 0));
  const [bufferAfter, setBufferAfter] = useState(String(initial?.bufferAfter ?? 0));
  const [noticeHours, setNoticeHours] = useState(String((initial?.minimumNotice ?? 240) / 60));
  const [horizon, setHorizon] = useState(String(initial?.horizonDays ?? 30));
  const [checked, setChecked] = useState<Set<string>>(new Set(initial?.calendarIds ?? (defaultCalendar ? [defaultCalendar.id] : [])));
  // "" stands for the default calendar.
  const [calendarId, setCalendarId] = useState(initial?.calendarId && initial.calendarId !== defaultCalendar?.id ? initial.calendarId : "");
  const [requiresApproval, setRequiresApproval] = useState(initial?.requiresApproval ?? false);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  const [url, setUrl] = useState(initial?.url ?? null);
  const [confirming, setConfirming] = useState<"delete" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
  }, []);
  useEffect(() => {
    const el = confirmRef.current;
    if (confirming && el && !el.open) el.showModal();
  }, [confirming]);

  function toggle<T>(set: Set<T>, value: T, on: boolean): Set<T> {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  }

  function setDay(day: number, changes: Partial<DayRow>) {
    setDays((rows) => ({ ...rows, [day]: { ...rows[day]!, ...changes } }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (durations.size === 0) return setError(t("bookingDialog.needDuration"));
    const windows: BookingWindow[] = [];
    for (const d of DAYS) {
      const row = days[d]!;
      if (row.on) windows.push({ day: d, start: row.start, end: row.end === "00:00" ? "24:00" : row.end });
      // Further windows of that day, from the API, stay as they were.
      windows.push(...(initial?.windows.filter((w) => w.day === d).slice(1) ?? []));
    }
    if (windows.length === 0) return setError(t("bookingDialog.needWindow"));
    setBusy(true);
    setError(null);
    try {
      await onSave({
        title,
        description,
        durations: [...durations].sort((a, b) => a - b),
        windows,
        timeZone: zone,
        bufferBefore: Number(bufferBefore),
        bufferAfter: Number(bufferAfter),
        minimumNotice: Math.round(Number(noticeHours) * 60),
        horizonDays: Number(horizon),
        calendarIds: [...checked],
        calendarId: calendarId || null,
        requiresApproval,
        enabled,
      });
    } catch (err) {
      setError(err instanceof ApiError && err.code === "invalid_booking_page" ? t("bookingDialog.invalid") : t("dialog.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function confirmed() {
    setBusy(true);
    try {
      if (confirming === "delete") await onDelete?.();
      else if (confirming === "reset" && onResetLink) setUrl((await onResetLink()).url);
      setConfirming(null);
    } catch {
      setError(confirming === "delete" ? t("dialog.deleteFailed") : t("dialog.saveFailed"));
      setConfirming(null);
    } finally {
      setBusy(false);
    }
  }

  const editable = calendars.filter((c) => c.role === "owner" || c.role === "editor");
  return (
    <dialog ref={dialog} className="event-dialog booking-dialog" aria-labelledby={titleId} onCancel={onClose} onClose={onClose}>
      <form onSubmit={submit}>
        <h2 id={titleId}>{initial ? t("bookingDialog.edit") : t("bookingDialog.new")}</h2>
        <label>
          {t("dialog.title")}
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required autoFocus />
        </label>
        <label>
          {t("bookingDialog.description")}
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={5000} rows={2} />
        </label>
        {url && (
          <div className="row booking-link">
            <label>
              {t("bookingDialog.link")}
              <input value={url} readOnly onFocus={(e) => e.target.select()} />
            </label>
            {onResetLink && (
              <button type="button" onClick={() => setConfirming("reset")} disabled={busy}>
                {t("bookingDialog.resetLink")}
              </button>
            )}
          </div>
        )}
        <fieldset>
          <legend>{t("bookingDialog.durations")}</legend>
          {DURATIONS.map((m) => (
            <label key={m} className="check">
              <input type="checkbox" checked={durations.has(m)} onChange={(e) => setDurations((s) => toggle(s, m, e.target.checked))} />
              {t("bookingDialog.minutes", { count: m })}
            </label>
          ))}
        </fieldset>
        <fieldset className="booking-days">
          <legend>{t("bookingDialog.availability")}</legend>
          {DAYS.map((d) => {
            const row = days[d]!;
            return (
              <div key={d} className="booking-day">
                <label className="check">
                  <input type="checkbox" checked={row.on} onChange={(e) => setDay(d, { on: e.target.checked })} />
                  {weekdayName(d)}
                </label>
                <input
                  type="time"
                  aria-label={t("bookingDialog.dayFrom", { day: weekdayName(d) })}
                  value={row.start}
                  disabled={!row.on}
                  onChange={(e) => setDay(d, { start: e.target.value })}
                  required={row.on}
                />
                <input
                  type="time"
                  aria-label={t("bookingDialog.dayTo", { day: weekdayName(d) })}
                  value={row.end === "24:00" ? "00:00" : row.end}
                  disabled={!row.on}
                  onChange={(e) => setDay(d, { end: e.target.value })}
                  required={row.on}
                />
              </div>
            );
          })}
        </fieldset>
        <label>
          {t("bookingDialog.timeZone")}
          <ZoneSelect zones={zones.includes(zone) ? zones : [zone, ...zones]} value={zone} onChange={setZone} />
        </label>
        <div className="row">
          <label>
            {t("bookingDialog.bufferBefore")}
            <input type="number" min={0} max={720} step={5} value={bufferBefore} onChange={(e) => setBufferBefore(e.target.value)} required />
          </label>
          <label>
            {t("bookingDialog.bufferAfter")}
            <input type="number" min={0} max={720} step={5} value={bufferAfter} onChange={(e) => setBufferAfter(e.target.value)} required />
          </label>
        </div>
        <div className="row">
          <label>
            {t("bookingDialog.notice")}
            <input type="number" min={0} max={8760} step="any" value={noticeHours} onChange={(e) => setNoticeHours(e.target.value)} required />
          </label>
          <label>
            {t("bookingDialog.horizon")}
            <input type="number" min={1} max={365} value={horizon} onChange={(e) => setHorizon(e.target.value)} required />
          </label>
        </div>
        <fieldset>
          <legend>{t("bookingDialog.checkCalendars")}</legend>
          {calendars.map((c) => (
            <label key={c.id} className="check">
              <input type="checkbox" checked={checked.has(c.id)} onChange={(e) => setChecked((s) => toggle(s, c.id, e.target.checked))} />
              {c.name}
            </label>
          ))}
        </fieldset>
        <label>
          {t("bookingDialog.addTo")}
          <select value={calendarId} onChange={(e) => setCalendarId(e.target.value)}>
            {editable.map((c) => (
              <option key={c.id} value={c.isDefault ? "" : c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={requiresApproval} onChange={(e) => setRequiresApproval(e.target.checked)} />
          {t("bookingDialog.approval")}
        </label>
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {t("bookingDialog.enabled")}
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {onDelete && (
            <button type="button" className="danger" onClick={() => setConfirming("delete")} disabled={busy}>
              {t("dialog.delete")}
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
      {confirming && (
        <dialog
          ref={confirmRef}
          className="calendar-dialog"
          role="alertdialog"
          aria-labelledby={confirmId}
          onCancel={(e) => {
            e.stopPropagation();
            setConfirming(null);
          }}
          onClose={(e) => e.stopPropagation()}
        >
          <h2 id={confirmId}>{confirming === "delete" ? t("bookingDialog.confirmDelete", { title: initial?.title ?? "" }) : t("bookingDialog.confirmReset")}</h2>
          <p>{confirming === "delete" ? t("bookingDialog.deleteWarning") : t("bookingDialog.resetWarning")}</p>
          <div className="actions">
            <span className="spacer" />
            <button type="button" onClick={() => setConfirming(null)} disabled={busy} autoFocus>
              {t("dialog.cancel")}
            </button>
            <button type="button" className="primary danger-fill" onClick={confirmed} disabled={busy}>
              {confirming === "delete" ? t("bookingDialog.deletePage") : t("bookingDialog.resetLink")}
            </button>
          </div>
        </dialog>
      )}
    </dialog>
  );
}

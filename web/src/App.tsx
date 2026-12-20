import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type CalendarEvent, type CalendarInfo, type CalendarInput, type EventInput, type Occurrence } from "./api.ts";
import { CalendarDialog, type CalendarDialogTarget } from "./CalendarDialog.tsx";
import { CalendarList } from "./CalendarList.tsx";
import { addDays, browserTimeZone, isoDate, parseIsoDate, startOfWeek } from "./dates.ts";
import { EventDetails } from "./EventDetails.tsx";
import { EventDialog, type DialogTarget } from "./EventDialog.tsx";
import { SharedCalendarDialog } from "./SharedCalendarDialog.tsx";
import { WeekView } from "./WeekView.tsx";

export interface Boot {
  user: { sub: string; username: string };
}

/** The date shown, from `?date=YYYY-MM-DD` (today without one). */
function dateFromUrl(): Date {
  return parseIsoDate(new URLSearchParams(window.location.search).get("date")) ?? new Date();
}

export function App({ boot }: { boot: Boot }) {
  const timeZone = useMemo(browserTimeZone, []);
  const [weekStart, setWeekStart] = useState(() => startOfWeek(dateFromUrl()));
  /** The User's calendars, in their order. */
  const [calendarList, setCalendarList] = useState<CalendarInfo[]>([]);
  const calendars = useMemo(() => new Map(calendarList.map((c) => [c.id, c])), [calendarList]);
  const [occurrences, setOccurrences] = useState<Occurrence[]>([]);
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [calendarDialog, setCalendarDialog] = useState<CalendarDialogTarget | null>(null);
  /** An event shown read-only (the User views its shared calendar). */
  const [details, setDetails] = useState<CalendarEvent | null>(null);

  const reloadCalendars = useCallback(async () => setCalendarList(await api.calendars()), []);

  useEffect(() => {
    reloadCalendars();
  }, [reloadCalendars]);

  // Hidden calendars' events stay loaded and are filtered out here, so
  // showing a calendar again needs no request.
  const shown = useMemo(() => occurrences.filter((o) => calendars.get(o.calendarId)?.hidden === false), [occurrences, calendars]);

  const reload = useCallback(async () => {
    setOccurrences(await api.occurrences(weekStart, addDays(weekStart, 7), timeZone));
  }, [weekStart, timeZone]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    const onPop = () => setWeekStart(startOfWeek(dateFromUrl()));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function goTo(date: Date) {
    const url = new URL(window.location.href);
    url.searchParams.set("date", isoDate(date));
    window.history.pushState(null, "", url);
    setWeekStart(startOfWeek(date));
  }

  async function open(occurrence: Occurrence) {
    if (occurrence.busyOnly) return;
    const event = await api.event(occurrence.eventId);
    // Viewers of a shared calendar read events; only owners and editors change them.
    if (calendars.get(event.calendarId)?.role === "viewer") setDetails(event);
    else setDialog({ kind: "edit", event });
  }

  async function saveSharedColor(color: string) {
    if (calendarDialog?.kind !== "edit") return;
    await api.updateCalendar(calendarDialog.calendar.id, { color });
    setCalendarDialog(null);
    await reloadCalendars();
  }

  async function leaveCalendar() {
    if (calendarDialog?.kind !== "edit") return;
    await api.unshare(calendarDialog.calendar.id, boot.user.sub);
    setCalendarDialog(null);
    await Promise.all([reloadCalendars(), reload()]);
  }

  async function save(fields: EventInput) {
    if (!dialog) return;
    if (dialog.kind === "new") await api.createEvent({ ...fields, timeZone });
    else await api.updateEvent(dialog.event.id, fields);
    setDialog(null);
    await reload();
  }

  async function remove() {
    if (dialog?.kind !== "edit") return;
    await api.deleteEvent(dialog.event.id);
    setDialog(null);
    await reload();
  }

  async function toggleCalendar(calendar: CalendarInfo, show: boolean) {
    setCalendarList((list) => list.map((c) => (c.id === calendar.id ? { ...c, hidden: !show } : c)));
    try {
      await api.updateCalendar(calendar.id, { hidden: !show });
    } finally {
      await reloadCalendars();
    }
  }

  async function moveCalendar(calendar: CalendarInfo, by: -1 | 1) {
    const ids = calendarList.map((c) => c.id);
    const from = ids.indexOf(calendar.id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    setCalendarList(ids.map((id) => calendars.get(id)!));
    try {
      await api.reorderCalendars(ids);
    } finally {
      await reloadCalendars();
    }
  }

  async function saveCalendar(fields: CalendarInput & { name: string }) {
    if (!calendarDialog) return;
    if (calendarDialog.kind === "new") await api.createCalendar(fields);
    else await api.updateCalendar(calendarDialog.calendar.id, fields);
    setCalendarDialog(null);
    await reloadCalendars();
  }

  async function deleteCalendar() {
    if (calendarDialog?.kind !== "edit") return;
    await api.deleteCalendar(calendarDialog.calendar.id);
    setCalendarDialog(null);
    await Promise.all([reloadCalendars(), reload()]);
  }

  const monthLabel = addDays(weekStart, 3).toLocaleDateString(undefined, { month: "long", year: "numeric" });

  return (
    <div className="app">
      <header className="top">
        <div className="nav">
          <button type="button" onClick={() => goTo(new Date())}>
            Today
          </button>
          <button type="button" aria-label="Previous week" onClick={() => goTo(addDays(weekStart, -7))}>
            ‹
          </button>
          <button type="button" aria-label="Next week" onClick={() => goTo(addDays(weekStart, 7))}>
            ›
          </button>
          <h1>{monthLabel}</h1>
        </div>
        <div className="account">
          <span className="username">{boot.user.username}</span>
          <form method="post" action="/auth/sign-out">
            <button type="submit">Sign out</button>
          </form>
        </div>
      </header>
      <div className="body">
        <CalendarList
          calendars={calendarList}
          onToggle={toggleCalendar}
          onMove={moveCalendar}
          onSettings={(calendar) => setCalendarDialog({ kind: "edit", calendar })}
          onNew={() => setCalendarDialog({ kind: "new" })}
        />
        <main>
          <WeekView
            weekStart={weekStart}
            occurrences={shown}
            calendars={calendars}
            onCreate={(start, end) => setDialog({ kind: "new", start, end })}
            onOpen={open}
          />
        </main>
      </div>
      {calendarDialog?.kind === "edit" && calendarDialog.calendar.role !== "owner" && (
        <SharedCalendarDialog
          key={calendarDialog.calendar.id}
          calendar={calendarDialog.calendar}
          onSave={saveSharedColor}
          onLeave={leaveCalendar}
          onClose={() => setCalendarDialog(null)}
        />
      )}
      {details && <EventDetails key={details.id} event={details} calendar={calendars.get(details.calendarId)} onClose={() => setDetails(null)} />}
      {calendarDialog && (calendarDialog.kind === "new" || calendarDialog.calendar.role === "owner") && (
        <CalendarDialog
          key={calendarDialog.kind === "edit" ? calendarDialog.calendar.id : "new"}
          target={calendarDialog}
          onSave={saveCalendar}
          onDelete={calendarDialog.kind === "edit" ? deleteCalendar : undefined}
          onClose={() => setCalendarDialog(null)}
        />
      )}
      {dialog && (
        <EventDialog
          key={dialog.kind === "edit" ? dialog.event.id : "new"}
          target={dialog}
          onSave={save}
          onDelete={dialog.kind === "edit" ? remove : undefined}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

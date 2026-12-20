import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type CalendarInfo, type CalendarInput, type EventInput, type Occurrence } from "./api.ts";
import { CalendarDialog, type CalendarDialogTarget } from "./CalendarDialog.tsx";
import { CalendarList } from "./CalendarList.tsx";
import { addDays, formatDate, isoDate, parseIsoDate, setTimeZone, startOfWeek, timeZones } from "./dates.ts";
import { EventDialog, ZoneSelect, type DialogTarget } from "./EventDialog.tsx";
import { WeekView } from "./WeekView.tsx";

export interface Boot {
  user: { sub: string; username: string; timeZone: string };
}

/** The date shown, from `?date=YYYY-MM-DD` (today, in the User's zone, without one). */
function dateFromUrl(): string {
  const date = new URLSearchParams(window.location.search).get("date");
  return date && parseIsoDate(date) ? date : isoDate(new Date());
}

export function App({ boot }: { boot: Boot }) {
  // Everything shows in the User's zone; the date helpers read it, so it
  // is set before any child renders.
  const [timeZone, setZone] = useState(boot.user.timeZone);
  setTimeZone(timeZone);
  const zones = useMemo(() => timeZones(timeZone), [timeZone]);
  const [date, setDate] = useState(dateFromUrl);
  const weekStart = useMemo(() => startOfWeek(parseIsoDate(date)!), [date, timeZone]);
  /** The User's calendars, in their order. */
  const [calendarList, setCalendarList] = useState<CalendarInfo[]>([]);
  const calendars = useMemo(() => new Map(calendarList.map((c) => [c.id, c])), [calendarList]);
  const [occurrences, setOccurrences] = useState<Occurrence[]>([]);
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [calendarDialog, setCalendarDialog] = useState<CalendarDialogTarget | null>(null);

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
    const onPop = () => setDate(dateFromUrl());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function goTo(date: Date) {
    const url = new URL(window.location.href);
    url.searchParams.set("date", isoDate(date));
    window.history.pushState(null, "", url);
    setDate(isoDate(date));
  }

  async function open(occurrence: Occurrence) {
    setDialog({ kind: "edit", event: await api.event(occurrence.eventId) });
  }

  async function save(fields: EventInput) {
    if (!dialog) return;
    if (dialog.kind === "new") await api.createEvent(fields);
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

  async function changeTimeZone(zone: string) {
    const me = await api.updateMe({ timeZone: zone });
    setZone(me.timeZone);
  }

  const monthLabel = formatDate(addDays(weekStart, 3), { month: "long", year: "numeric" });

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
          <ZoneSelect label="Time zone" zones={zones} value={timeZone} onChange={changeTimeZone} />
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
      {calendarDialog && (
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
          timeZone={timeZone}
          onSave={save}
          onDelete={dialog.kind === "edit" ? remove : undefined}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

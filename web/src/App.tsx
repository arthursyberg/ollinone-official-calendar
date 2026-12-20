import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type CalendarInfo, type CalendarInput, type EventInput, type Occurrence } from "./api.ts";
import { CalendarDialog, type CalendarDialogTarget } from "./CalendarDialog.tsx";
import { CalendarList } from "./CalendarList.tsx";
import { addDays, browserTimeZone, isoDate, parseIsoDate, startOfWeek } from "./dates.ts";
import { EventDialog, type DialogTarget } from "./EventDialog.tsx";
import { useEventDrag, withPreview } from "./eventDrag.ts";
import { StatusBar } from "./StatusBar.tsx";
import { changes, type Change } from "./undo.ts";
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

  /** The User's last change, which Undo reverts, and what the status bar says. */
  const [lastChange, setLastChange] = useState<Change | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  function record(change: Change) {
    setLastChange(change);
    setStatus(change.message);
  }

  const reloadCalendars = useCallback(async () => setCalendarList(await api.calendars()), []);

  useEffect(() => {
    reloadCalendars();
  }, [reloadCalendars]);

  // Hidden calendars' events stay loaded and are filtered out here, so
  // showing a calendar again needs no request.
  const shown = useMemo(() => occurrences.filter((o) => calendars.get(o.calendarId)?.hidden === false), [occurrences, calendars]);

  // Only the newest request's answer is shown: an older one (another week,
  // or from before a change) can arrive after it.
  const latestLoad = useRef(0);
  const reload = useCallback(async () => {
    const load = ++latestLoad.current;
    const result = await api.occurrences(weekStart, addDays(weekStart, 7), timeZone);
    if (load === latestLoad.current) setOccurrences(result);
  }, [weekStart, timeZone]);

  useEffect(() => {
    reload();
  }, [reload]);

  const drag = useEventDrag({
    async onCommit(occurrence, start, end) {
      try {
        const before = await api.event(occurrence.eventId);
        await api.updateEvent(occurrence.eventId, { start: start.toISOString(), end: end.toISOString() });
        record(changes.edited(before, "Event moved"));
      } catch {
        setStatus("Couldn't move the event.");
      } finally {
        await reload();
        drag.clearPreview();
      }
    },
  });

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
    setDialog({ kind: "edit", event: await api.event(occurrence.eventId) });
  }

  async function save(fields: EventInput) {
    if (!dialog) return;
    if (dialog.kind === "new") {
      record(changes.created(await api.createEvent({ ...fields, timeZone })));
    } else {
      await api.updateEvent(dialog.event.id, fields);
      record(changes.edited(dialog.event));
    }
    setDialog(null);
    await reload();
  }

  async function remove() {
    if (dialog?.kind !== "edit") return;
    await api.deleteEvent(dialog.event.id);
    record(changes.deleted(dialog.event));
    setDialog(null);
    await reload();
  }

  async function duplicate() {
    if (dialog?.kind !== "edit") return;
    const copy = await api.duplicateEvent(dialog.event.id);
    record(changes.created(copy, "Event duplicated"));
    // Open the copy, to change what differs.
    setDialog({ kind: "edit", event: copy });
    await reload();
  }

  async function undo() {
    const change = lastChange;
    if (!change) return;
    setLastChange(null);
    try {
      await change.revert();
      setStatus("Change undone");
    } catch {
      setStatus("Couldn't undo.");
    }
    await reload();
  }

  // Ctrl+Z (Cmd+Z) undoes, unless the User is typing or a dialog is open.
  const undoKey = useRef<(() => void) | undefined>(undefined);
  undoKey.current = dialog || calendarDialog ? undefined : undo;
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== "z" || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (!undoKey.current) return;
      e.preventDefault();
      undoKey.current();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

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
            occurrences={withPreview(shown, drag.preview)}
            calendars={calendars}
            onCreate={(start, end) => setDialog({ kind: "new", start, end })}
            onOpen={open}
            onEventPointerDown={drag.onEventPointerDown}
          />
        </main>
      </div>
      <StatusBar message={status} onUndo={lastChange ? undo : undefined} onDismiss={() => setStatus(null)} />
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
          calendars={calendarList.filter((c) => c.role === "owner")}
          onSave={save}
          onDelete={dialog.kind === "edit" ? remove : undefined}
          onDuplicate={dialog.kind === "edit" ? duplicate : undefined}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

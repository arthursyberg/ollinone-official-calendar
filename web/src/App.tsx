import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AgendaView } from "./AgendaView.tsx";
import {
  api,
  canEditEvents,
  canEditOccurrence,
  offlineState,
  type CalendarEvent,
  type CalendarInfo,
  type CalendarInput,
  type EventInput,
  type Occurrence,
  type OccurrenceTarget,
  type QuickAddDraft,
  type Scope,
  type Task,
  type TaskInput,
  type ViewSettings,
} from "./api.ts";
import { CalendarDialog, type CalendarDialogTarget } from "./CalendarDialog.tsx";
import { CalendarList } from "./CalendarList.tsx";
import { addDaysToIso, isoDate, parseIsoDate, setTimeZone, timeZones, yearOf } from "./dates.ts";
import { EventDetails } from "./EventDetails.tsx";
import { EventDialog, ZoneSelect, type DialogTarget } from "./EventDialog.tsx";
import { useEventDrag, withPreview } from "./eventDrag.ts";
import { useLiveUpdates } from "./live.ts";
import { MiniMonth } from "./MiniMonth.tsx";
import { MonthView } from "./MonthView.tsx";
import { QuickAdd } from "./QuickAdd.tsx";
import { ScopeDialog } from "./ScopeDialog.tsx";
import { SearchBox } from "./SearchBox.tsx";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { TaskDialog, type TaskDialogTarget } from "./TaskDialog.tsx";
import type { TaskProps } from "./TaskItem.tsx";
import { TaskList } from "./TaskList.tsx";
import { SharedCalendarDialog } from "./SharedCalendarDialog.tsx";
import { StatusBar } from "./StatusBar.tsx";
import { undoable, type Change } from "./undo.ts";
import { parseView, periodName, step, viewName, viewRange, VIEWS, viewTitle, type ViewKind } from "./views.ts";
import { WeekView } from "./WeekView.tsx";
import { YearView } from "./YearView.tsx";

export interface Boot {
  user: { sub: string; username: string; timeZone: string };
}

interface ScopeQuestion {
  action: "edit" | "delete";
  allowThis: boolean;
  answer(scope: Scope | null): void;
}

/** How often the now line moves. */
const TICK_MS = 30_000;

/**
 * The view and date shown, from `?view=…&date=YYYY-MM-DD` (the week of
 * today, in the User's zone, without them). The date stays `YYYY-MM-DD` so
 * a change of zone keeps the same day.
 */
/** Quick add's guests that name a User Calendar knows, as usernames to invite. */
function knownGuests(guests: QuickAddDraft["guests"]): string[] {
  return guests.flatMap((g) => (g.sub && g.username ? [g.username] : []));
}

function placeFromUrl(): { view: ViewKind; date: string } {
  const params = new URLSearchParams(window.location.search);
  const date = params.get("date");
  return { view: parseView(params.get("view")), date: date && parseIsoDate(date) ? date : isoDate(new Date()) };
}

export function App({ boot }: { boot: Boot }) {
  // Everything shows in the User's zone. The date helpers read it, so it
  // is set here, before any child renders.
  const [timeZone, setZone] = useState(boot.user.timeZone);
  setTimeZone(timeZone);
  const zones = useMemo(() => timeZones(timeZone), [timeZone]);
  const [place, setPlace] = useState(placeFromUrl);
  const view = place.view;
  // Local midnight of that day depends on the zone.
  const date = useMemo(() => parseIsoDate(place.date)!, [place.date, timeZone]);
  const [now, setNow] = useState(() => new Date());
  const offline = useSyncExternalStore(offlineState.subscribe, offlineState.get);
  const [settings, setSettings] = useState<ViewSettings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The User's calendars, in their order. */
  const [calendarList, setCalendarList] = useState<CalendarInfo[]>([]);
  const calendars = useMemo(() => new Map(calendarList.map((c) => [c.id, c])), [calendarList]);
  const [occurrences, setOccurrences] = useState<Occurrence[]>([]);
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [calendarDialog, setCalendarDialog] = useState<CalendarDialogTarget | null>(null);
  /** Tasks due in the shown range, and every task (the sidebar lists the undated ones). */
  const [rangeTasks, setRangeTasks] = useState<Task[]>([]);
  const [allTasks, setAllTasks] = useState<Task[]>([]);
  const [taskDialog, setTaskDialog] = useState<TaskDialogTarget | null>(null);
  /** An event shown read-only (the User views its shared calendar). */
  const [details, setDetails] = useState<CalendarEvent | null>(null);
  /** The question "which occurrences?" while it's open, and how to answer it. */
  const [scopeQuestion, setScopeQuestion] = useState<ScopeQuestion | null>(null);

  /** The User's last change, which Undo reverts, and what the status bar says. */
  const [lastChange, setLastChange] = useState<Change | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  function record(change: Change) {
    setLastChange(change);
    setStatus(change.message);
  }

  // Live updates fetch the list at any moment: keep only the newest
  // request's answer, and drop answers older than a change made here.
  const calendarsVersion = useRef(0);
  const reloadCalendars = useCallback(async () => {
    const version = ++calendarsVersion.current;
    const list = await api.calendars();
    if (version === calendarsVersion.current) setCalendarList(list);
  }, []);

  useEffect(() => {
    reloadCalendars();
    api.settings().then(setSettings);
  }, [reloadCalendars]);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const range = useMemo(() => (settings ? viewRange(view, date, settings) : null), [view, date, settings]);
  const rangeStart = range?.start.getTime();
  const rangeEnd = range?.end.getTime();

  // Hidden calendars' events stay loaded and are filtered out here, so
  // showing a calendar again needs no request.
  const shown = useMemo(() => occurrences.filter((o) => calendars.get(o.calendarId)?.hidden === false), [occurrences, calendars]);

  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (rangeStart === undefined || rangeEnd === undefined) return;
    // Paging quickly can answer out of order: keep only the newest request's answer.
    const request = ++latest.current;
    let result: Occurrence[];
    try {
      result = await api.occurrences(new Date(rangeStart), new Date(rangeEnd), timeZone);
    } catch (error) {
      // Offline with no copy of this range: show it empty rather than the last range's events.
      if (request === latest.current) setOccurrences([]);
      throw error;
    }
    if (request === latest.current) setOccurrences(result);
  }, [rangeStart, rangeEnd, timeZone]);

  useEffect(() => {
    reload();
  }, [reload]);

  const latestTasks = useRef(0);
  const reloadTasks = useCallback(async () => {
    if (rangeStart === undefined || rangeEnd === undefined) return;
    const request = ++latestTasks.current;
    const due = { from: isoDate(new Date(rangeStart)), to: isoDate(new Date(rangeEnd)) };
    let inRange: Task[], all: Task[];
    try {
      [inRange, all] = await Promise.all([api.tasks(due), api.tasks()]);
    } catch (error) {
      // Offline with no copy of this range: show no tasks rather than the last range's.
      if (request === latestTasks.current) setRangeTasks([]);
      throw error;
    }
    if (request !== latestTasks.current) return;
    setRangeTasks(inRange);
    setAllTasks(all);
  }, [rangeStart, rangeEnd]);

  useEffect(() => {
    reloadTasks();
  }, [reloadTasks]);

  const drag = useEventDrag({
    async onCommit(occurrence, start, end) {
      try {
        const times = { start: start.toISOString(), end: end.toISOString() };
        if (occurrence.originalStart) {
          // One occurrence of a repeating event: which ones move?
          const scope = await askScope("edit");
          if (scope) await changeOccurrence(occurrence.eventId, times, { occurrence: occurrence.originalStart, scope }, "Event moved");
        } else {
          const before = await api.event(occurrence.eventId);
          await api.updateEvent(occurrence.eventId, times);
          record(undoable.edited(before, "Event moved"));
        }
      } catch {
        setStatus("Couldn't move the event.");
      } finally {
        await reload();
        drag.clearPreview();
      }
    },
  });

  // Someone (maybe this User elsewhere) changed something this User sees.
  const live = useLiveUpdates(() => {
    reloadCalendars();
    reload();
    reloadTasks();
  });

  useEffect(() => {
    const onPop = () => setPlace(placeFromUrl());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function goTo(next: Date, nextView: ViewKind = view) {
    const url = new URL(window.location.href);
    url.searchParams.set("view", nextView);
    url.searchParams.set("date", isoDate(next));
    window.history.pushState(null, "", url);
    setPlace({ view: nextView, date: isoDate(next) });
  }

  async function open(occurrence: Occurrence) {
    if (occurrence.busyOnly) return;
    const event = await api.event(occurrence.eventId, occurrence.originalStart);
    // Viewers of a shared calendar read events, and guests answer them;
    // owners and editors change them (and guests the organizer lets).
    if (event.invitation) {
      if (event.guestPermissions.modify) setDialog({ kind: "edit", event });
      else setDetails(event);
    } else if (calendars.get(event.calendarId)?.role === "viewer") setDetails(event);
    else setDialog({ kind: "edit", event });
  }

  /** A search result: show its day, then open it. */
  function showFound(occurrence: Occurrence) {
    goTo(occurrence.allDay ? parseIsoDate(occurrence.start)! : new Date(occurrence.start));
    open(occurrence);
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

  /** Asks which occurrences of a repeating event a change means; null if the User cancels. */
  function askScope(action: "edit" | "delete", allowThis = true): Promise<Scope | null> {
    return new Promise((resolve) =>
      setScopeQuestion({
        action,
        allowThis,
        answer(scope) {
          setScopeQuestion(null);
          resolve(scope);
        },
      }),
    );
  }

  /**
   * Changes occurrences of a repeating event, remembering the whole series
   * as it was (and the series "following" splits off) for Undo.
   */
  async function changeOccurrence(id: string, changes: EventInput, target: OccurrenceTarget, message: string) {
    const series = await api.event(id);
    const changed = await api.updateEvent(id, changes, target);
    record(undoable.edited(series, message, changed.id !== id ? changed : undefined));
  }

  async function save(fields: EventInput) {
    if (!dialog) return;
    if (dialog.kind === "new") {
      record(undoable.created(await api.createEvent(fields)));
    } else if (dialog.event.originalStart) {
      // One occurrence of a repeating event: which ones does the change
      // mean? A new rule or calendar can't apply to one occurrence alone.
      const { rrule, calendarId, ...rest } = fields;
      const seriesWide = rrule !== dialog.event.rrule || (calendarId !== undefined && calendarId !== dialog.event.calendarId);
      const scope = await askScope("edit", !seriesWide);
      if (!scope) return;
      await changeOccurrence(dialog.event.id, scope === "this" ? rest : fields, { occurrence: dialog.event.originalStart, scope }, "Event saved");
    } else {
      await api.updateEvent(dialog.event.id, fields);
      record(undoable.edited(dialog.event));
    }
    setDialog(null);
    await reload();
  }

  async function remove() {
    if (dialog?.kind !== "edit") return;
    if (dialog.event.originalStart) {
      const scope = await askScope("delete");
      if (!scope) return;
      const series = await api.event(dialog.event.id);
      await api.deleteEvent(dialog.event.id, { occurrence: dialog.event.originalStart, scope });
      record(undoable.deleted(series));
    } else {
      await api.deleteEvent(dialog.event.id);
      record(undoable.deleted(dialog.event));
    }
    setDialog(null);
    await reload();
  }

  /** Creates a quick add draft and shows the day it lands on. */
  async function quickAdd(draft: QuickAddDraft) {
    const { guests, ...fields } = draft;
    // Guests that name a User Calendar knows are invited; the rest stay in the title only.
    const event = await api.createEvent({ ...fields, guests: knownGuests(guests) });
    record(undoable.created(event));
    goTo(event.allDay ? parseIsoDate(event.start)! : new Date(event.start));
    await reload();
  }

  /** Opens a quick add draft in the event dialog, to change it before saving. */
  function quickAddMore(draft: QuickAddDraft) {
    const { guests, ...fields } = draft;
    const start = draft.allDay ? parseIsoDate(draft.start)! : new Date(draft.start);
    const end = draft.allDay ? parseIsoDate(addDaysToIso(draft.end, -1))! : new Date(draft.end);
    setDialog({ kind: "new", start, end, draft: { ...fields, guests: knownGuests(guests) } });
  }

  async function changeTimeZone(zone: string) {
    const me = await api.updateMe({ timeZone: zone });
    setZone(me.timeZone);
  }

  async function duplicate() {
    if (dialog?.kind !== "edit") return;
    const copy = await api.duplicateEvent(dialog.event.id);
    record(undoable.created(copy, "Event duplicated"));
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
  undoKey.current = dialog || calendarDialog || taskDialog || details || settingsOpen ? undefined : undo;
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

  async function saveSettings(changes: ViewSettings) {
    setSettings(await api.updateSettings(changes));
    setSettingsOpen(false);
  }

  async function toggleCalendar(calendar: CalendarInfo, show: boolean) {
    calendarsVersion.current++;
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
    calendarsVersion.current++;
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

  async function toggleTask(task: Task, completed: boolean) {
    const mark = (list: Task[]) => list.map((t) => (t.id === task.id ? { ...t, completed } : t));
    // A reload already in flight read the old state: drop it so it can't undo the tick.
    latestTasks.current++;
    setRangeTasks(mark);
    setAllTasks(mark);
    try {
      await api.updateTask(task.id, { completed });
    } finally {
      await reloadTasks();
    }
  }

  async function saveTask(fields: TaskInput) {
    if (!taskDialog) return;
    if (taskDialog.kind === "new") await api.createTask(fields);
    else await api.updateTask(taskDialog.task.id, fields);
    setTaskDialog(null);
    await reloadTasks();
  }

  async function deleteTask() {
    if (taskDialog?.kind !== "edit") return;
    await api.deleteTask(taskDialog.task.id);
    setTaskDialog(null);
    await reloadTasks();
  }

  const openTask = (task: Task) => setTaskDialog({ kind: "edit", task });
  const taskProps: TaskProps = { tasks: rangeTasks, onToggle: toggleTask, onOpen: openTask };
  const openDay = (day: Date) => goTo(day, "day");
  const startDrag: typeof drag.onEventPointerDown = (e, occurrence) => {
    if (canEditOccurrence(occurrence, calendars)) drag.onEventPointerDown(e, occurrence);
  };
  const create = (start: Date, end: Date) => setDialog({ kind: "new", start, end });
  const period = settings ? periodName(view, settings) : "";

  return (
    <div className="app" data-live={live}>
      <header className="top">
        <div className="nav">
          <button type="button" onClick={() => goTo(new Date())}>
            Today
          </button>
          <button type="button" aria-label={`Previous ${period}`} disabled={!settings} onClick={() => goTo(step(view, date, -1, settings!))}>
            ‹
          </button>
          <button type="button" aria-label={`Next ${period}`} disabled={!settings} onClick={() => goTo(step(view, date, 1, settings!))}>
            ›
          </button>
          <h1>{range ? viewTitle(view, date, range) : ""}</h1>
        </div>
        <QuickAdd onAdd={quickAdd} onMore={quickAddMore} />
        {settings && (
          <div className="views" role="group" aria-label="View">
            {VIEWS.map((v) => (
              <button key={v} type="button" aria-pressed={v === view} onClick={() => goTo(date, v)}>
                {viewName(v, settings)}
              </button>
            ))}
          </div>
        )}
        <div className="account">
          <SearchBox calendars={calendars} onPick={showFound} />
          <ZoneSelect label="Time zone" zones={zones} value={timeZone} onChange={changeTimeZone} />
          <button type="button" onClick={() => setSettingsOpen(true)} disabled={!settings}>
            Settings
          </button>
          <span className="username">{boot.user.username}</span>
          <form method="post" action="/auth/sign-out">
            <button type="submit">Sign out</button>
          </form>
        </div>
      </header>
      {offline && (
        <p className="offline" role="status">
          You're offline: showing the copy saved on this device. Changes can't be saved until you're back online.
        </p>
      )}
      <div className="body">
        <aside className="sidebar">
          {settings && <MiniMonth date={date} weekStart={settings.weekStart} today={now} onPick={(d) => goTo(d)} />}
          <CalendarList
            calendars={calendarList}
            onToggle={toggleCalendar}
            onMove={moveCalendar}
            onSettings={(calendar) => setCalendarDialog({ kind: "edit", calendar })}
            onNew={() => setCalendarDialog({ kind: "new" })}
          />
          <TaskList tasks={allTasks} onToggle={toggleTask} onOpen={openTask} onNew={() => setTaskDialog({ kind: "new", dueDate: null })} />
        </aside>
        <main>
          {settings && range && (view === "day" || view === "week" || view === "custom") && (
            <WeekView
              key={view}
              days={range.days}
              label={viewTitle(view, date, range)}
              settings={settings}
              timeZone={timeZone}
              now={now}
              occurrences={withPreview(shown, drag.preview)}
              calendars={calendars}
              onCreate={create}
              onOpen={open}
              taskProps={taskProps}
              onEventPointerDown={startDrag}
            />
          )}
          {settings && range && view === "month" && (
            <MonthView
              days={range.days}
              month={date}
              settings={settings}
              now={now}
              occurrences={withPreview(shown, drag.preview)}
              calendars={calendars}
              onOpenDay={openDay}
              onOpen={open}
              onCreate={create}
              taskProps={taskProps}
              onEventPointerDown={startDrag}
            />
          )}
          {settings && view === "year" && (
            <YearView year={yearOf(date)} settings={settings} now={now} occurrences={shown} onOpenDay={openDay} />
          )}
          {range && view === "agenda" && (
            <AgendaView start={range.start} end={range.end} occurrences={shown} calendars={calendars} onOpen={open} taskProps={taskProps} />
          )}
        </main>
      </div>
      <StatusBar message={status} onUndo={lastChange ? undo : undefined} onDismiss={() => setStatus(null)} />
      {settingsOpen && settings && <SettingsDialog settings={settings} onSave={saveSettings} onClose={() => setSettingsOpen(false)} />}
      {calendarDialog?.kind === "edit" && calendarDialog.calendar.role !== "owner" && (
        <SharedCalendarDialog
          key={calendarDialog.calendar.id}
          calendar={calendarDialog.calendar}
          onSave={saveSharedColor}
          onLeave={leaveCalendar}
          onClose={() => setCalendarDialog(null)}
        />
      )}
      {details && (
        <EventDetails
          key={details.id}
          event={details}
          calendar={calendars.get(details.calendarId)}
          me={boot.user.sub}
          onChanged={() => reload()}
          onClose={() => setDetails(null)}
        />
      )}
      {calendarDialog && (calendarDialog.kind === "new" || calendarDialog.calendar.role === "owner") && (
        <CalendarDialog
          key={calendarDialog.kind === "edit" ? calendarDialog.calendar.id : "new"}
          target={calendarDialog}
          onSave={saveCalendar}
          onDelete={calendarDialog.kind === "edit" ? deleteCalendar : undefined}
          onClose={() => setCalendarDialog(null)}
        />
      )}
      {taskDialog && (
        <TaskDialog
          key={taskDialog.kind === "edit" ? taskDialog.task.id : "new"}
          target={taskDialog}
          onSave={saveTask}
          onDelete={taskDialog.kind === "edit" ? deleteTask : undefined}
          onClose={() => setTaskDialog(null)}
        />
      )}
      {dialog && (
        <EventDialog
          key={dialog.kind === "edit" ? `${dialog.event.id}@${dialog.event.originalStart ?? ""}` : "new"}
          target={dialog}
          timeZone={timeZone}
          calendars={calendarList.filter(canEditEvents)}
          onSave={save}
          onDelete={dialog.kind === "edit" && !dialog.event.invitation ? remove : undefined}
          onDuplicate={dialog.kind === "edit" ? duplicate : undefined}
          onClose={() => setDialog(null)}
          me={boot.user.sub}
          guestMode={dialog.kind === "edit" && Boolean(dialog.event.invitation)}
          onEventMoved={() => {
            // The dialog's times are stale now.
            setDialog(null);
            setStatus("Proposed time accepted");
            reload();
          }}
        />
      )}
      {scopeQuestion && (
        <ScopeDialog
          action={scopeQuestion.action}
          allowThis={scopeQuestion.allowThis}
          onChoose={scopeQuestion.answer}
          onCancel={() => scopeQuestion.answer(null)}
        />
      )}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AgendaView } from "./AgendaView.tsx";
import {
  api,
  canEditEvents,
  canEditOccurrence,
  occurrenceKey,
  offlineState,
  type CalendarEvent,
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
import { addDaysToIso, atMinutes, isoDate, minutesInto, parseIsoDate, setTimeZone, startOfDay, timeZones, yearOf } from "./dates.ts";
import { t } from "./i18n.ts";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { useShortcuts } from "./shortcuts.ts";
import { useCalendars, useOccurrences, useTasks } from "./data.ts";
import { applyTheme, saveTheme, savedTheme, type Theme } from "./theme.ts";
import { hhmmMinutes } from "./WeekView.tsx";
import { EventDetails } from "./EventDetails.tsx";
import { EventDialog, type DialogTarget } from "./EventDialog.tsx";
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
import { Avatar } from "./Avatar.tsx";
import { Icon } from "./Icon.tsx";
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
 * Single keys that work anywhere but in a text field or a dialog (listed
 * for the User by ShortcutsDialog.tsx). Ctrl+Z undoes.
 */
const VIEW_KEYS: Record<string, ViewKind> = { d: "day", w: "week", m: "month", y: "year", a: "agenda", x: "custom" };
const VIEW_KEY_OF = Object.fromEntries(Object.entries(VIEW_KEYS).map(([key, v]) => [v, key])) as Record<ViewKind, string>;

/** "Good morning, ana": by the hour in the User's zone. */
function greeting(now: Date, name: string): string {
  const hour = Math.floor(minutesInto(startOfDay(now), now) / 60);
  const key = hour < 5 ? "greeting.night" : hour < 12 ? "greeting.morning" : hour < 18 ? "greeting.afternoon" : "greeting.evening";
  return t(key, { name });
}

/** Quick add's guests that name a User Calendar knows, as usernames to invite. */
function knownGuests(guests: QuickAddDraft["guests"]): string[] {
  return guests.flatMap((g) => (g.sub && g.username ? [g.username] : []));
}

/**
 * The view and date shown, from `?view=…&date=YYYY-MM-DD` (defaulting to
 * `"day"` on narrow viewports under 768 px and `"week"` otherwise, and
 * today in the User's zone). The date stays `YYYY-MM-DD` so a change of
 * zone keeps the same day.
 */
function placeFromUrl(): { view: ViewKind; date: string } {
  const params = new URLSearchParams(window.location.search);
  const date = params.get("date");
  const fallback: ViewKind = window.matchMedia("(max-width: 767px)").matches ? "day" : "week";
  return { view: parseView(params.get("view"), fallback), date: date && parseIsoDate(date) ? date : isoDate(new Date()) };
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
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const closeSidebarButtonRef = useRef<HTMLButtonElement>(null);
  const restoreSidebarFocusRef = useRef(false);
  const wasSidebarOpenRef = useRef(false);
  const dialogOpenerRef = useRef<HTMLElement | null>(null);
  const wasDialogOpenRef = useRef(false);
  const [theme, setTheme] = useState<Theme>(savedTheme);
  useEffect(() => applyTheme(theme), [theme]);
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [calendarDialog, setCalendarDialog] = useState<CalendarDialogTarget | null>(null);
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

  const { calendarList, calendars, reloadCalendars, toggleCalendar, moveCalendar } = useCalendars();

  useEffect(() => {
    api.settings().then(setSettings);
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const range = useMemo(() => (settings ? viewRange(view, date, settings) : null), [view, date, settings]);
  const rangeStart = range?.start.getTime();
  const rangeEnd = range?.end.getTime();

  const { occurrences, reload } = useOccurrences(rangeStart, rangeEnd, timeZone);
  const { rangeTasks, allTasks, reloadTasks, toggleTask } = useTasks(rangeStart, rangeEnd);

  // Hidden calendars' events stay loaded and are filtered out here, so
  // showing a calendar again needs no request.
  const shown = useMemo(() => occurrences.filter((o) => calendars.get(o.calendarId)?.hidden === false), [occurrences, calendars]);

  const drag = useEventDrag({
    async onCommit(occurrence, start, end) {
      try {
        const times = { start, end };
        if (occurrence.originalStart) {
          // One occurrence of a repeating event: which ones move?
          const scope = await askScope("edit");
          if (scope) await changeOccurrence(occurrence.eventId, times, { occurrence: occurrence.originalStart, scope }, t("status.moved"));
        } else {
          const before = await api.event(occurrence.eventId);
          await api.updateEvent(occurrence.eventId, times);
          record(undoable.edited(before, t("status.moved")));
        }
      } catch {
        setStatus(t("status.moveFailed"));
      } finally {
        await reload();
      }
    },
    editable: (key) => shown.find((o) => occurrenceKey(o) === key && !o.busyOnly && canEditOccurrence(o, calendars)),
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
    return changed.id;
  }

  /** Saves the event dialog; the saved event's id (a split series: the new one's). */
  async function save(fields: EventInput): Promise<string | undefined> {
    if (!dialog) return;
    let id: string;
    if (dialog.kind === "new") {
      const created = await api.createEvent(fields);
      record(undoable.created(created));
      id = created.id;
    } else if (dialog.event.originalStart) {
      // One occurrence of a repeating event: which ones does the change
      // mean? A new rule or calendar can't apply to one occurrence alone.
      const { rrule, calendarId, ...rest } = fields;
      const seriesWide = rrule !== dialog.event.rrule || (calendarId !== undefined && calendarId !== dialog.event.calendarId);
      const scope = await askScope("edit", !seriesWide);
      if (!scope) return;
      id = await changeOccurrence(dialog.event.id, scope === "this" ? rest : fields, { occurrence: dialog.event.originalStart, scope }, t("status.saved"));
    } else {
      await api.updateEvent(dialog.event.id, fields);
      record(undoable.edited(dialog.event));
      id = dialog.event.id;
    }
    setDialog(null);
    await reload();
    return id;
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
    try {
      await reload();
    } finally {
      setDialog(null);
    }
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
    record(undoable.created(copy, t("status.duplicated")));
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
      setStatus(t("status.undone"));
    } catch {
      setStatus(t("status.undoFailed"));
    }
    await reload();
  }

  /** A new event from the keyboard: the next hour today, else the start of the working day on the date shown. */
  function createFromKeyboard() {
    if (!settings) return;
    const day = startOfDay(date);
    const minutes =
      isoDate(day) === isoDate(now) ? Math.min(23 * 60, (Math.floor(minutesInto(day, now) / 60) + 1) * 60) : hhmmMinutes(settings.workingHours.start);
    setDialog({ kind: "new", start: atMinutes(day, minutes), end: atMinutes(day, Math.min(minutes + 60, 24 * 60)) });
  }

  // Keyboard shortcuts (VIEW_KEYS, ShortcutsDialog.tsx), unless the User is
  // typing or a dialog is open. Ctrl+Z (Cmd+Z) undoes.
  useShortcuts((e) => {
    if (dialog || calendarDialog || taskDialog || details || settingsOpen || shortcutsOpen || scopeQuestion) return false;
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() !== "z" || e.shiftKey || e.altKey || !lastChange) return false;
      undo();
      return true;
    }
    if (e.altKey) return false;
    if (e.key === "?") {
      setShortcutsOpen(true);
      return true;
    }
    if (!settings || e.shiftKey) return false;
    const key = e.key.toLowerCase();
    const nextView = VIEW_KEYS[key];
    if (nextView) goTo(date, nextView);
    else if (key === "t") goTo(new Date());
    else if (key === "j" || key === "n") goTo(step(view, date, 1, settings));
    else if (key === "k" || key === "p") goTo(step(view, date, -1, settings));
    else if (key === "c") createFromKeyboard();
    else return false;
    return true;
  });

  async function saveSettings(changes: ViewSettings) {
    setSettings(await api.updateSettings(changes));
    setSettingsOpen(false);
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
  const visibleOccurrences = drag.pickedUp ? shown : withPreview(shown, drag.preview);
  const period = settings ? periodName(view, settings) : "";

  const nextLabel = t("nav.next", { period });
  const previousLabel = t("nav.previous", { period });
  const anyDialogOpen = Boolean(dialog || calendarDialog || taskDialog || details || settingsOpen || shortcutsOpen || scopeQuestion);
  if (!wasDialogOpenRef.current && anyDialogOpen) {
    const active = document.activeElement;
    dialogOpenerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }

  useEffect(() => {
    const wasOpen = wasDialogOpenRef.current;
    wasDialogOpenRef.current = anyDialogOpen;
    if (!anyDialogOpen && wasOpen) {
      const opener = dialogOpenerRef.current;
      dialogOpenerRef.current = null;
      const restore = () => {
        if (opener?.isConnected && opener.getClientRects().length > 0) opener.focus();
        else document.querySelector<HTMLElement>("[data-view]")?.focus();
      };
      restore();
      const raf = requestAnimationFrame(() => {
        if (document.activeElement === document.body) restore();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [anyDialogOpen]);

  function openSidebar() {
    restoreSidebarFocusRef.current = false;
    setSidebarOpen(true);
  }

  function closeSidebar(restoreFocus = true) {
    restoreSidebarFocusRef.current = restoreFocus;
    setSidebarOpen(false);
  }

  /** Runs a sidebar action, closing the drawer on narrow viewports without returning focus to the menu button. */
  function fromSidebar<T>(action: () => T): T {
    if (sidebarOpen) closeSidebar(false);
    return action();
  }

  useEffect(() => {
    if (sidebarOpen && !wasSidebarOpenRef.current) {
      closeSidebarButtonRef.current?.focus();
    } else if (!sidebarOpen && wasSidebarOpenRef.current && restoreSidebarFocusRef.current) {
      menuButtonRef.current?.focus();
    }
    wasSidebarOpenRef.current = sidebarOpen;
  }, [sidebarOpen]);

  useEffect(() => {
    if (!sidebarOpen || anyDialogOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSidebar(true);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen, anyDialogOpen]);

  return (
    <div className="app" data-live={live}>
      <aside id="sidebar" className={sidebarOpen ? "sidebar open" : "sidebar"}>
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <Icon name="home" size={20} />
          </span>
          <span>
            <span className="brand-name">{t("app.title")}</span>
            <span className="brand-greeting">{greeting(now, boot.user.username)}</span>
          </span>
          <button
            ref={closeSidebarButtonRef}
            type="button"
            className="icon sidebar-close"
            aria-label={t("nav.closeMenu")}
            title={t("nav.closeMenu")}
            onClick={() => closeSidebar(true)}
          >
            <Icon name="close" />
          </button>
        </div>
        <button
          type="button"
          className="primary create-button"
          onClick={() => fromSidebar(createFromKeyboard)}
          disabled={!settings}
        >
          <Icon name="plus" size={18} />
          {t("nav.create")}
          <kbd aria-hidden>C</kbd>
        </button>
        <QuickAdd
          onAdd={(draft) => fromSidebar(() => quickAdd(draft))}
          onMore={(draft) => fromSidebar(() => quickAddMore(draft))}
        />
        {settings && (
          <MiniMonth
            date={date}
            weekStart={settings.weekStart}
            today={now}
            onPick={(d) => fromSidebar(() => goTo(d))}
          />
        )}
        <CalendarList
          calendars={calendarList}
          onToggle={toggleCalendar}
          onMove={moveCalendar}
          onSettings={(calendar) => fromSidebar(() => setCalendarDialog({ kind: "edit", calendar }))}
          onNew={() => fromSidebar(() => setCalendarDialog({ kind: "new" }))}
        />
        <TaskList
          tasks={allTasks}
          onToggle={toggleTask}
          onOpen={(task) => fromSidebar(() => openTask(task))}
          onNew={() => fromSidebar(() => setTaskDialog({ kind: "new", dueDate: null }))}
        />
        <div className="side-foot">
          <span className="who">
            <Avatar name={boot.user.username} />
            <span className="username">{boot.user.username}</span>
          </span>
          <button
            type="button"
            className="icon"
            aria-label={t("nav.shortcuts")}
            title={t("nav.shortcuts")}
            onClick={() => fromSidebar(() => setShortcutsOpen(true))}
          >
            <Icon name="keyboard" />
          </button>
        </div>
      </aside>
      {sidebarOpen && <div className="sidebar-backdrop" aria-hidden="true" onClick={() => closeSidebar(true)} />}
      <div className="main">
        <header className="top">
          <button
            ref={menuButtonRef}
            type="button"
            className="icon menu-button"
            aria-label={t("nav.menu")}
            title={t("nav.menu")}
            aria-expanded={sidebarOpen}
            aria-controls="sidebar"
            onClick={openSidebar}
          >
            <Icon name="menu" />
          </button>
          <div className="nav">
            <button type="button" className="today-button" onClick={() => goTo(new Date())}>
              {t("nav.today")}
            </button>
            <button type="button" className="icon" aria-label={previousLabel} title={previousLabel} disabled={!settings} onClick={() => goTo(step(view, date, -1, settings!))}>
              <Icon name="chevronLeft" />
            </button>
            <button type="button" className="icon" aria-label={nextLabel} title={nextLabel} disabled={!settings} onClick={() => goTo(step(view, date, 1, settings!))}>
              <Icon name="chevronRight" />
            </button>
          </div>
          <div className="title-block">
            <h1>{range ? viewTitle(view, date, range) : ""}</h1>
          </div>
          {settings && (
            <>
              <div className="views" role="group" aria-label={t("nav.views")}>
                {VIEWS.map((v) => (
                  <button key={v} type="button" aria-pressed={v === view} title={t("nav.viewKey", { key: VIEW_KEY_OF[v].toUpperCase() })} onClick={() => goTo(date, v)}>
                    {viewName(v, settings)}
                  </button>
                ))}
              </div>
              <select
                className="view-select"
                aria-label={t("nav.views")}
                value={view}
                onChange={(e) => goTo(date, e.target.value as ViewKind)}
              >
                {VIEWS.map((v) => (
                  <option key={v} value={v}>
                    {viewName(v, settings)}
                  </option>
                ))}
              </select>
            </>
          )}
          <div className="top-tools">
            <button
              type="button"
              className="icon mobile-create-button"
              aria-label={t("nav.create")}
              title={t("nav.create")}
              disabled={!settings}
              onClick={createFromKeyboard}
            >
              <Icon name="plus" />
            </button>
            <SearchBox calendars={calendars} onPick={showFound} />
            <button type="button" className="icon" aria-label={t("nav.settings")} title={t("nav.settings")} onClick={() => setSettingsOpen(true)} disabled={!settings}>
              <Icon name="settings" />
            </button>
          </div>
        </header>
        {offline && (
          <p className="offline" role="status">
            <Icon name="wifiOff" />
            {t("offline.notice")}
          </p>
        )}
        <main className="sheet">
          {settings && range && (view === "day" || view === "week" || view === "custom") && (
            <WeekView
              key={view}
              days={range.days}
              label={viewTitle(view, date, range)}
              settings={settings}
              timeZone={timeZone}
              now={now}
              occurrences={visibleOccurrences}
              calendars={calendars}
              onCreate={create}
              onOpen={open}
              taskProps={taskProps}
              onEventPointerDown={startDrag}
              pickedUp={drag.pickedUp}
              preview={drag.pickedUp ? drag.preview : null}
            />
          )}
          {settings && range && view === "month" && (
            <MonthView
              days={range.days}
              month={date}
              settings={settings}
              now={now}
              occurrences={visibleOccurrences}
              calendars={calendars}
              onOpenDay={openDay}
              onOpen={open}
              onCreate={create}
              taskProps={taskProps}
              onEventPointerDown={startDrag}
              pickedUp={drag.pickedUp}
              preview={drag.pickedUp ? drag.preview : null}
            />
          )}
          {settings && view === "year" && (
            <YearView year={yearOf(date)} settings={settings} now={now} occurrences={shown} onOpenDay={openDay} />
          )}
          {range && view === "agenda" && (
            <AgendaView start={range.start} end={range.end} now={now} occurrences={shown} calendars={calendars} onOpen={open} taskProps={taskProps} />
          )}
        </main>
      </div>
      <p id="event-keys-help" hidden>
        {t("event.keysHelp")}
      </p>
      <StatusBar message={status} onUndo={lastChange ? undo : undefined} onDismiss={() => setStatus(null)} />
      {settingsOpen && settings && (
        <SettingsDialog
          settings={settings}
          theme={theme}
          onTheme={(next) => {
            saveTheme(next);
            setTheme(next);
          }}
          timeZone={timeZone}
          zones={zones}
          onTimeZone={changeTimeZone}
          onSave={saveSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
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
            setStatus(t("status.proposalAccepted"));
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

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AgendaView } from "./AgendaView.tsx";
import {
  api,
  canEditEvents,
  canEditOccurrence,
  occurrenceKey,
  offlineState,
  type Booking,
  type BookingPage,
  type BookingPageInput,
  signOutStarted,
  type CalendarEvent,
  type CalendarInfo,
  type CalendarInput,
  type EventInput,
  type Occurrence,
  type OccurrenceTarget,
  type ReminderAlert,
  type QuickAddDraft,
  type Scope,
  type Task,
  type TaskInput,
  type ViewSettings,
} from "./api.ts";
import { BookingList } from "./BookingList.tsx";
import { BookingPageDialog, type BookingDialogTarget } from "./BookingPageDialog.tsx";
import { CalendarDialog, type CalendarDialogTarget } from "./CalendarDialog.tsx";
import { CalendarList } from "./CalendarList.tsx";
import { addDaysToIso, atMinutes, isoDate, minutesInto, parseIsoDate, setTimeZone, startOfDay, timeZones, yearOf } from "./dates.ts";
import { t } from "./i18n.ts";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { applyTheme, saveTheme, savedTheme, type Theme } from "./theme.ts";
import { hhmmMinutes } from "./WeekView.tsx";
import { EventDetails } from "./EventDetails.tsx";
import { EventDialog, ZoneSelect, type DialogTarget } from "./EventDialog.tsx";
import { useEventDrag, withPreview } from "./eventDrag.ts";
import { useLiveUpdates } from "./live.ts";
import { ReminderAlerts } from "./ReminderAlerts.tsx";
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
  /** Whether the Admin set up mail: only then can guests outside the Hub be invited by email. */
  mail: boolean;
}

interface ScopeQuestion {
  action: "edit" | "delete";
  allowThis: boolean;
  answer(scope: Scope | null): void;
}

/** How often the now line moves. */
const TICK_MS = 30_000;

/** Screens this narrow (phones) get the touch layout (styles.css) and open on the day view. */
const PHONE = "(max-width: 640px)";

/**
 * Single keys that work anywhere but in a text field or a dialog (listed
 * for the User by ShortcutsDialog.tsx). Ctrl+Z undoes.
 */
const VIEW_KEYS: Record<string, ViewKind> = { d: "day", w: "week", m: "month", y: "year", a: "agenda", x: "custom" };

/** Quick add's guests that name a User Calendar knows, as usernames to invite. */
function knownGuests(guests: QuickAddDraft["guests"]): string[] {
  return guests.flatMap((g) => (g.sub && g.username ? [g.username] : []));
}

/**
 * The view and date shown, from `?view=…&date=YYYY-MM-DD` (the week of
 * today, in the User's zone, without them; the day on a phone). The date
 * stays `YYYY-MM-DD` so a change of zone keeps the same day.
 */
function placeFromUrl(): { view: ViewKind; date: string } {
  const params = new URLSearchParams(window.location.search);
  const date = params.get("date");
  const view = params.get("view") ?? (window.matchMedia?.(PHONE).matches ? "day" : null);
  return { view: parseView(view), date: date && parseIsoDate(date) ? date : isoDate(new Date()) };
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
  /** The sidebar, on a phone (always shown on wider screens). */
  const [menuOpen, setMenuOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>(savedTheme);
  useEffect(() => applyTheme(theme), [theme]);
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

  // Booking pages and the bookings waiting for approval (sidebar).
  const [bookingPages, setBookingPages] = useState<BookingPage[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [bookingDialog, setBookingDialog] = useState<BookingDialogTarget | null>(null);
  const latestBookings = useRef(0);
  const reloadBookings = useCallback(async () => {
    const request = ++latestBookings.current;
    const [pages, list] = await Promise.all([api.bookingPages(), api.bookings()]);
    if (request !== latestBookings.current) return;
    setBookingPages(pages);
    setBookings(list);
  }, []);

  useEffect(() => {
    reloadBookings().catch(() => {});
  }, [reloadBookings]);

  async function saveBookingPage(input: BookingPageInput) {
    if (bookingDialog?.kind === "edit") await api.updateBookingPage(bookingDialog.page.id, input);
    else await api.createBookingPage(input);
    setBookingDialog(null);
    await reloadBookings();
  }

  async function deleteBookingPage() {
    if (bookingDialog?.kind !== "edit") return;
    await api.deleteBookingPage(bookingDialog.page.id);
    setBookingDialog(null);
    await reloadBookings();
  }

  async function resetBookingLink(): Promise<BookingPage> {
    if (bookingDialog?.kind !== "edit") throw new Error("no page");
    const page = await api.resetBookingLink(bookingDialog.page.id);
    await reloadBookings();
    return page;
  }

  async function decideBooking(booking: Booking, approve: boolean) {
    await api.decideBooking(booking.id, approve);
    await Promise.all([reloadBookings(), reload()]);
  }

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
  const [alerts, setAlerts] = useState<ReminderAlert[]>([]);
  const live = useLiveUpdates(
    () => {
      reloadCalendars();
      reload();
      reloadTasks();
      reloadBookings().catch(() => {});
    },
    (alert) => setAlerts((shown) => (shown.some((a) => a.tag === alert.tag) ? shown : [...shown, alert])),
  );

  /** Opens the event a reminder was for, on its day. */
  async function openReminded(alert: ReminderAlert) {
    setAlerts((shown) => shown.filter((a) => a.tag !== alert.tag));
    goTo(new Date(alert.start), "day");
    await open({ eventId: alert.eventId, originalStart: alert.occurrence } as Occurrence).catch(() => {});
  }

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
  const shortcut = useRef<((e: KeyboardEvent) => boolean) | undefined>(undefined);
  shortcut.current = (e) => {
    if (dialog || calendarDialog || taskDialog || bookingDialog || details || settingsOpen || shortcutsOpen || scopeQuestion) return false;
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
  };
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat) return;
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable], dialog")) return;
      if (shortcut.current?.(e)) e.preventDefault();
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
          <button
            type="button"
            className="icon menu-button"
            aria-label={t("nav.menu")}
            aria-expanded={menuOpen}
            aria-controls="sidebar"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            ☰
          </button>
          <button type="button" onClick={() => goTo(new Date())}>
            {t("nav.today")}
          </button>
          <button type="button" aria-label={t("nav.previous", { period })} disabled={!settings} onClick={() => goTo(step(view, date, -1, settings!))}>
            ‹
          </button>
          <button type="button" aria-label={t("nav.next", { period })} disabled={!settings} onClick={() => goTo(step(view, date, 1, settings!))}>
            ›
          </button>
          <h1>{range ? viewTitle(view, date, range) : ""}</h1>
        </div>
        <QuickAdd onAdd={quickAdd} onMore={quickAddMore} />
        {settings && (
          <div className="views" role="group" aria-label={t("nav.views")}>
            {VIEWS.map((v) => (
              <button key={v} type="button" aria-pressed={v === view} onClick={() => goTo(date, v)}>
                {viewName(v, settings)}
              </button>
            ))}
          </div>
        )}
        <div className="account">
          <SearchBox calendars={calendars} onPick={showFound} />
          <ZoneSelect label={t("nav.timeZone")} zones={zones} value={timeZone} onChange={changeTimeZone} />
          <button type="button" className="icon" aria-label={t("nav.shortcuts")} onClick={() => setShortcutsOpen(true)}>
            ?
          </button>
          <button type="button" onClick={() => setSettingsOpen(true)} disabled={!settings}>
            {t("nav.settings")}
          </button>
          <span className="username">{boot.user.username}</span>
          <form method="post" action="/auth/sign-out" onSubmit={signOutStarted}>
            <button type="submit">{t("nav.signOut")}</button>
          </form>
        </div>
      </header>
      {offline && (
        <p className="offline" role="status">
          {t("offline.notice")}
        </p>
      )}
      <div className="body">
        <aside id="sidebar" className={menuOpen ? "sidebar open" : "sidebar"}>
          {settings && (
            <MiniMonth
              date={date}
              weekStart={settings.weekStart}
              today={now}
              onPick={(d) => {
                setMenuOpen(false);
                goTo(d);
              }}
            />
          )}
          <CalendarList
            calendars={calendarList}
            onToggle={toggleCalendar}
            onMove={moveCalendar}
            onSettings={(calendar) => setCalendarDialog({ kind: "edit", calendar })}
            onNew={() => setCalendarDialog({ kind: "new" })}
          />
          <TaskList tasks={allTasks} onToggle={toggleTask} onOpen={openTask} onNew={() => setTaskDialog({ kind: "new", dueDate: null })} />
          <BookingList
            pages={bookingPages}
            bookings={bookings}
            onOpen={(page) => setBookingDialog({ kind: "edit", page })}
            onNew={() => setBookingDialog({ kind: "new" })}
            onDecide={decideBooking}
          />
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
      <ReminderAlerts alerts={alerts} onOpen={openReminded} onDismiss={(alert) => setAlerts((shown) => shown.filter((a) => a.tag !== alert.tag))} />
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
      {bookingDialog && (
        <BookingPageDialog
          key={bookingDialog.kind === "edit" ? bookingDialog.page.id : "new"}
          target={bookingDialog}
          calendars={calendarList}
          zones={zones}
          timeZone={timeZone}
          onSave={saveBookingPage}
          onDelete={bookingDialog.kind === "edit" ? deleteBookingPage : undefined}
          onResetLink={bookingDialog.kind === "edit" ? resetBookingLink : undefined}
          onClose={() => setBookingDialog(null)}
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

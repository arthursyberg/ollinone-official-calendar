import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Booking, type BookingPage, type CalendarInfo, type Occurrence, type Task } from "./api.ts";
import { isoDate } from "./dates.ts";

// The data App shows, each loaded by its own hook. Live updates (and
// changes made here) reload at any moment, so each hook keeps only its
// newest request's answer, and drops answers older than an optimistic
// change made here.

/** The User's calendars, in their order, with showing/hiding and reordering. */
export function useCalendars() {
  const [calendarList, setCalendarList] = useState<CalendarInfo[]>([]);
  const calendars = useMemo(() => new Map(calendarList.map((c) => [c.id, c])), [calendarList]);
  const version = useRef(0);
  const reloadCalendars = useCallback(async () => {
    const request = ++version.current;
    const list = await api.calendars();
    if (request === version.current) setCalendarList(list);
  }, []);

  useEffect(() => {
    reloadCalendars();
  }, [reloadCalendars]);

  async function toggleCalendar(calendar: CalendarInfo, show: boolean) {
    version.current++;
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
    version.current++;
    setCalendarList(ids.map((id) => calendars.get(id)!));
    try {
      await api.reorderCalendars(ids);
    } finally {
      await reloadCalendars();
    }
  }

  return { calendarList, calendars, reloadCalendars, toggleCalendar, moveCalendar };
}

/** The occurrences in the range shown (`start`/`end` in ms; undefined until settings load). */
export function useOccurrences(rangeStart: number | undefined, rangeEnd: number | undefined, timeZone: string) {
  const [occurrences, setOccurrences] = useState<Occurrence[]>([]);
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

  return { occurrences, reload };
}

/** Tasks due in the range shown, and every task (the sidebar lists the undated ones), with ticking off. */
export function useTasks(rangeStart: number | undefined, rangeEnd: number | undefined) {
  const [rangeTasks, setRangeTasks] = useState<Task[]>([]);
  const [allTasks, setAllTasks] = useState<Task[]>([]);
  const latest = useRef(0);
  const reloadTasks = useCallback(async () => {
    if (rangeStart === undefined || rangeEnd === undefined) return;
    const request = ++latest.current;
    const due = { from: isoDate(new Date(rangeStart)), to: isoDate(new Date(rangeEnd)) };
    let inRange: Task[], all: Task[];
    try {
      [inRange, all] = await Promise.all([api.tasks(due), api.tasks()]);
    } catch (error) {
      // Offline with no copy of this range: show no tasks rather than the last range's.
      if (request === latest.current) setRangeTasks([]);
      throw error;
    }
    if (request !== latest.current) return;
    setRangeTasks(inRange);
    setAllTasks(all);
  }, [rangeStart, rangeEnd]);

  useEffect(() => {
    reloadTasks();
  }, [reloadTasks]);

  async function toggleTask(task: Task, completed: boolean) {
    const mark = (list: Task[]) => list.map((t) => (t.id === task.id ? { ...t, completed } : t));
    // A reload already in flight read the old state: drop it so it can't undo the tick.
    latest.current++;
    setRangeTasks(mark);
    setAllTasks(mark);
    try {
      await api.updateTask(task.id, { completed });
    } finally {
      await reloadTasks();
    }
  }

  return { rangeTasks, allTasks, reloadTasks, toggleTask };
}

/** Booking pages and the bookings waiting for approval (sidebar). */
export function useBookings() {
  const [bookingPages, setBookingPages] = useState<BookingPage[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const latest = useRef(0);
  const reloadBookings = useCallback(async () => {
    const request = ++latest.current;
    const [pages, list] = await Promise.all([api.bookingPages(), api.bookings()]);
    if (request !== latest.current) return;
    setBookingPages(pages);
    setBookings(list);
  }, []);

  useEffect(() => {
    reloadBookings().catch(() => {});
  }, [reloadBookings]);

  return { bookingPages, bookings, reloadBookings };
}

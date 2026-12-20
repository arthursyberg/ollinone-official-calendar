import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { occurrenceKey, type Occurrence } from "./api.ts";
import { MINUTES_PER_DAY, parseIsoDate, shiftWall } from "./dates.ts";

/**
 * Dragging events to move and resize them, for every view.
 *
 * The views only mark up their DOM; this module does the rest:
 * - a day is an element with `data-date="YYYY-MM-DD"`; a day that is a
 *   time column (24 hours top to bottom) also has `data-time-grid`;
 * - an event calls `onEventPointerDown(e, occurrence)` on pointer down,
 *   and a resize handle inside it (an element with `data-resize`) makes
 *   that a resize.
 *
 * Dropping on another day moves the event by whole days; in a time column
 * the vertical distance also moves it, in 15-minute steps. Resizing (time
 * columns only) moves the end. While dragging, `preview` holds the new
 * times so the views can draw the event there; on release `onCommit` gets
 * them. A month view gets moving by days for free by marking its cells.
 */

export const SNAP_MINUTES = 15;
const THRESHOLD_PX = 4;

export interface DragPreview {
  /** The `occurrenceKey` of the occurrence being dragged (one repeating event has many). */
  key: string;
  start: Date;
  end: Date;
}

interface Gesture {
  occurrence: Occurrence;
  mode: "move" | "resize";
  originDate: Date;
  originMinutes: number | null;
  x: number;
  y: number;
  dragging: boolean;
}

interface Options {
  /** The User released a drag that changed the event's times. */
  onCommit(occurrence: Occurrence, start: Date, end: Date): void;
}

export function useEventDrag({ onCommit }: Options) {
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const commit = useRef(onCommit);
  commit.current = onCommit;

  const onEventPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>, occurrence: Occurrence) => {
    if (e.button !== 0) return;
    const cell = dayAt(e.clientX, e.clientY);
    if (!cell) return;
    e.preventDefault();
    e.stopPropagation();
    gesture.current = {
      occurrence,
      mode: (e.target as HTMLElement).closest("[data-resize]") ? "resize" : "move",
      originDate: cell.date,
      originMinutes: cell.minutes,
      x: e.clientX,
      y: e.clientY,
      dragging: false,
    };
  }, []);

  useEffect(() => {
    function newTimes(g: Gesture, clientX: number, clientY: number): DragPreview | null {
      const cell = dayAt(clientX, clientY);
      if (!cell) return null;
      const days = Math.round((cell.date.getTime() - g.originDate.getTime()) / 86_400_000);
      const minutes =
        cell.minutes !== null && g.originMinutes !== null
          ? Math.round((cell.minutes - g.originMinutes) / SNAP_MINUTES) * SNAP_MINUTES
          : 0;
      const start = new Date(g.occurrence.start);
      const end = new Date(g.occurrence.end);
      if (g.mode === "resize") {
        if (cell.minutes === null) return null;
        const minEnd = new Date(start.getTime() + SNAP_MINUTES * 60_000);
        const moved = shift(end, days, minutes);
        return { key: occurrenceKey(g.occurrence), start, end: moved < minEnd ? minEnd : moved };
      }
      const movedStart = shift(start, days, minutes);
      return { key: occurrenceKey(g.occurrence), start: movedStart, end: new Date(movedStart.getTime() + (end.getTime() - start.getTime())) };
    }

    function onMove(e: PointerEvent) {
      const g = gesture.current;
      if (!g) return;
      if (!g.dragging && Math.hypot(e.clientX - g.x, e.clientY - g.y) <= THRESHOLD_PX) return;
      g.dragging = true;
      const next = newTimes(g, e.clientX, e.clientY);
      if (next) setPreview(next);
    }

    function onUp(e: PointerEvent) {
      const g = gesture.current;
      gesture.current = null;
      if (!g?.dragging) return;
      // The click that follows a drag isn't a click on the event. If none
      // comes (the event moved away from under the pointer), the next
      // press clears this.
      suppressClick.current = true;
      const next = newTimes(g, e.clientX, e.clientY);
      const unchanged =
        !next || (next.start.getTime() === new Date(g.occurrence.start).getTime() && next.end.getTime() === new Date(g.occurrence.end).getTime());
      if (unchanged) {
        setPreview(null);
        return;
      }
      // The preview stays until the caller has saved and reloaded (`clearPreview`).
      setPreview(next);
      commit.current(g.occurrence, next.start, next.end);
    }

    function onAnyPointerDown() {
      suppressClick.current = false;
    }

    function onCancel() {
      gesture.current = null;
      setPreview(null);
    }

    function onClick(e: MouseEvent) {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      e.stopPropagation();
      e.preventDefault();
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("pointerdown", onAnyPointerDown, true);
    window.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("pointerdown", onAnyPointerDown, true);
      window.removeEventListener("click", onClick, true);
    };
  }, []);

  const clearPreview = useCallback(() => setPreview(null), []);

  return { preview, onEventPointerDown, clearPreview };
}

/** The occurrences with the one being dragged at its preview times. */
export function withPreview(occurrences: Occurrence[], preview: DragPreview | null): Occurrence[] {
  if (!preview) return occurrences;
  return occurrences.map((o) =>
    occurrenceKey(o) === preview.key ? { ...o, start: preview.start.toISOString(), end: preview.end.toISOString() } : o,
  );
}

/**
 * The day under a point, and for a time column the minutes since its top.
 * Past the visible part of a time column (over the all-day row, say) the
 * column straight above or below still counts, at the time hidden there.
 */
function dayAt(clientX: number, clientY: number): { date: Date; minutes: number | null } | null {
  const el =
    document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-date]") ??
    [...document.querySelectorAll<HTMLElement>("[data-date][data-time-grid]")].find((column) => {
      const rect = column.getBoundingClientRect();
      return clientX >= rect.left && clientX < rect.right;
    });
  const date = parseIsoDate(el?.dataset.date ?? null);
  if (!el || !date) return null;
  if (!el.hasAttribute("data-time-grid")) return { date, minutes: null };
  const rect = el.getBoundingClientRect();
  const minutes = ((clientY - rect.top) / rect.height) * MINUTES_PER_DAY;
  return { date, minutes: Math.min(MINUTES_PER_DAY, Math.max(0, minutes)) };
}

/** `days` later on the calendar, then `minutes` later on the clock, in the User's zone (`dates.ts`). */
function shift(time: Date, days: number, minutes: number): Date {
  return shiftWall(time, days, minutes);
}

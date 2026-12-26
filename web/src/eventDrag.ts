import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { isBanner } from "./all-day.ts";
import { occurrenceKey, type Occurrence } from "./api.ts";
import { addDaysToIso, MINUTES_PER_DAY, parseIsoDate, shiftWall } from "./dates.ts";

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
 * All-day events and other bars (see `isBanner`) move by whole days only,
 * wherever they are; all-day ones keep their `YYYY-MM-DD` dates.
 *
 * On touch, a short tap opens the event and moving immediately scrolls
 * the view; holding for 400 ms (within 8 px) picks the event up
 * (`pickedUp` holds its `occurrenceKey` so the view keeps the origin
 * element mounted while rendering `preview` at the target).
 *
 * The keyboard does the same: an editable event element carries
 * `data-occurrence-key` (`occurrenceKey`), and with it focused the arrow keys move it (Up/Down
 * 15 minutes in a time column, a week elsewhere; Left/Right a day) and
 * Shift+Up/Down changes its length (time columns only). Each press is
 * committed, and focus follows the event when it moves to another day.
 */

export const SNAP_MINUTES = 15;
const THRESHOLD_PX = 4;
const LONG_PRESS_MS = 400;
const TOUCH_CANCEL_PX = 8;

/** New times, as occurrences carry them: instants, or dates for all-day events. */
export interface DragPreview {
  /** The `occurrenceKey` of the occurrence being dragged (one repeating event has many). */
  key: string;
  start: string;
  end: string;
}

interface Gesture {
  occurrence: Occurrence;
  mode: "move" | "resize";
  originDate: Date;
  originMinutes: number | null;
  x: number;
  y: number;
  dragging: boolean;
  touch: boolean;
  pointerId: number;
  captureTarget: HTMLElement | null;
  timer: ReturnType<typeof setTimeout> | null;
}

interface Options {
  /** The User released a drag (or pressed a key) that changed the event's times (as `DragPreview` has them). */
  onCommit(occurrence: Occurrence, start: string, end: string): Promise<void>;
  /** The occurrence the User may change, by `occurrenceKey`; undefined for any other. */
  editable(key: string): Occurrence | undefined;
}

export function useEventDrag({ onCommit, editable }: Options) {
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const [pickedUp, setPickedUp] = useState<string | null>(null);
  const latestPreview = useRef<DragPreview | null>(null);
  latestPreview.current = preview;
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  const find = useRef(editable);
  find.current = editable;
  /** The event moved with the keyboard, which keeps focus wherever it is drawn. */
  const focused = useRef<string | null>(null);

  function clearTimer() {
    if (gesture.current?.timer) {
      clearTimeout(gesture.current.timer);
      gesture.current.timer = null;
    }
  }

  /** Commits new times; their preview stays until the caller has saved and reloaded, unless a newer one replaced it. */
  const save = useCallback((occurrence: Occurrence, next: DragPreview) => {
    latestPreview.current = next;
    setPreview(next);
    commit.current(occurrence, next.start, next.end).finally(() => setPreview((p) => (p === next ? null : p)));
  }, []);

  useEffect(() => {
    const id = focused.current;
    if (!id) return;
    const el = document.querySelector<HTMLElement>(`[data-occurrence-key="${CSS.escape(id)}"]`);
    if (el && document.activeElement !== el) el.focus();
  });

  const onEventPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>, occurrence: Occurrence) => {
    if (e.button !== 0) return;
    const cell = dayAt(e.clientX, e.clientY);
    if (!cell) return;
    const touch = e.pointerType === "touch";
    const mode = (e.target as HTMLElement).closest("[data-resize]") ? "resize" : "move";
    if (!touch) {
      e.preventDefault();
      e.stopPropagation();
    }
    clearTimer();
    const pointerId = e.pointerId;
    const captureTarget = (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-view]");
    const timer = touch
      ? setTimeout(() => {
          const g = gesture.current;
          if (!g || g.pointerId !== pointerId) return;
          g.dragging = true;
          g.timer = null;
          try {
            g.captureTarget?.setPointerCapture(pointerId);
          } catch {
            // Pointer already ended.
          }
          setPickedUp(occurrenceKey(occurrence));
        }, LONG_PRESS_MS)
      : null;
    gesture.current = {
      occurrence,
      mode,
      originDate: cell.date,
      originMinutes: cell.minutes,
      x: e.clientX,
      y: e.clientY,
      dragging: false,
      touch,
      pointerId,
      captureTarget,
      timer,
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
      if (g.mode === "resize" && cell.minutes === null) return null;
      return changed(g.occurrence, g.mode, days, minutes);
    }

    function onMove(e: PointerEvent) {
      const g = gesture.current;
      if (!g || e.pointerId !== g.pointerId) return;
      if (g.touch && !g.dragging) {
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > TOUCH_CANCEL_PX) {
          clearTimer();
          gesture.current = null;
        }
        return;
      }
      if (!g.dragging && Math.hypot(e.clientX - g.x, e.clientY - g.y) <= THRESHOLD_PX) return;
      g.dragging = true;
      const next = newTimes(g, e.clientX, e.clientY);
      if (next) setPreview(next);
    }

    function onUp(e: PointerEvent) {
      const g = gesture.current;
      if (g && e.pointerId !== g.pointerId) return;
      clearTimer();
      gesture.current = null;
      setPickedUp(null);
      if (!g?.dragging) return;
      // The click that follows a drag isn't a click on the event. If none
      // comes (the event moved away from under the pointer), the next
      // press clears this.
      suppressClick.current = true;
      const next = newTimes(g, e.clientX, e.clientY);
      if (!next || same(next, g.occurrence)) {
        setPreview(null);
        return;
      }
      save(g.occurrence, next);
    }

    function onTouchMove(e: TouchEvent) {
      if (gesture.current?.touch && gesture.current.dragging) e.preventDefault();
    }

    function onContextMenu(e: MouseEvent) {
      if (gesture.current?.touch) e.preventDefault();
    }

    function onAnyPointerDown() {
      suppressClick.current = false;
      focused.current = null;
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const step = ({ ArrowUp: -1, ArrowDown: 1, ArrowLeft: -1, ArrowRight: 1 } as Record<string, number>)[e.key];
      if (step === undefined) return;
      const el = (e.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-occurrence-key]");
      const found = el ? find.current(el.dataset.occurrenceKey!) : undefined;
      if (!el || !found) return;
      // Presses before the last one is saved build on it.
      const pending = latestPreview.current;
      const occurrence = pending?.key === occurrenceKey(found) ? { ...found, start: pending.start, end: pending.end } : found;
      const timeGrid = !isBanner(occurrence) && el.closest("[data-time-grid]") !== null;
      const vertical = e.key === "ArrowUp" || e.key === "ArrowDown";
      let next: DragPreview;
      if (e.shiftKey) {
        if (!timeGrid || !vertical) return;
        next = changed(occurrence, "resize", 0, step * SNAP_MINUTES);
      } else if (vertical) {
        next = timeGrid ? changed(occurrence, "move", 0, step * SNAP_MINUTES) : changed(occurrence, "move", step * 7, 0);
      } else {
        next = changed(occurrence, "move", step, 0);
      }
      e.preventDefault();
      if (same(next, occurrence)) return;
      focused.current = occurrenceKey(found);
      save(found, next);
    }

    function onCancel() {
      clearTimer();
      gesture.current = null;
      setPickedUp(null);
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
    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimer();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("pointerdown", onAnyPointerDown, true);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("click", onClick, true);
    };
  }, []);



  return { preview, pickedUp, onEventPointerDown };
}

/** The occurrences with the one being dragged at its preview times. */
export function withPreview(occurrences: Occurrence[], preview: DragPreview | null): Occurrence[] {
  if (!preview) return occurrences;
  return occurrences.map((o) => (occurrenceKey(o) === preview.key ? { ...o, start: preview.start, end: preview.end } : o));
}

/**
 * New times for `o`: moved (or its end moved, for "resize") by `days` on
 * the calendar and `minutes` on the clock. Bars move by days only; an
 * end never comes before the start plus one step (15 minutes, or a day).
 */
function changed(o: Occurrence, mode: "move" | "resize", days: number, minutes: number): DragPreview {
  if (o.allDay) {
    if (mode === "resize") {
      const end = addDaysToIso(o.end, days);
      return { key: occurrenceKey(o), start: o.start, end: end > o.start ? end : addDaysToIso(o.start, 1) };
    }
    return { key: occurrenceKey(o), start: addDaysToIso(o.start, days), end: addDaysToIso(o.end, days) };
  }
  const start = new Date(o.start);
  const end = new Date(o.end);
  if (isBanner(o)) minutes = 0;
  if (mode === "resize") {
    const minEnd = new Date(start.getTime() + SNAP_MINUTES * 60_000);
    const moved = shift(end, days, minutes);
    return { key: occurrenceKey(o), start: o.start, end: (moved < minEnd ? minEnd : moved).toISOString() };
  }
  const movedStart = shift(start, days, minutes);
  return {
    key: occurrenceKey(o),
    start: movedStart.toISOString(),
    end: new Date(movedStart.getTime() + (end.getTime() - start.getTime())).toISOString(),
  };
}

/** Whether the times are the occurrence's own. */
function same(times: DragPreview, o: Occurrence): boolean {
  const at = (value: string) => (o.allDay ? value : new Date(value).getTime());
  return at(times.start) === at(o.start) && at(times.end) === at(o.end);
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

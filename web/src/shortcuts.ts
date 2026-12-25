import { useEffect, useRef } from "react";

/**
 * Calls `handle` for each key pressed anywhere but in a text field or a
 * dialog (and not a repeat); when it answers true the key is used up
 * (`preventDefault`). `handle` may change on every render.
 */
export function useShortcuts(handle: (e: KeyboardEvent) => boolean) {
  const current = useRef(handle);
  current.current = handle;
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat) return;
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable], dialog")) return;
      if (current.current(e)) e.preventDefault();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

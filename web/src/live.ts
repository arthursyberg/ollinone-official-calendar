import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";

export type LiveState = "connecting" | "connected";

/** How soon after a change the page fetches again: bursts of changes become one fetch. */
const SETTLE_MS = 150;
/** How long to wait before reconnecting after the server refused the stream (e.g. the Hub is down). */
const RECONNECT_MS = 5000;

/**
 * Follows `/api/updates` (src/live.ts on the server) and calls `refresh`
 * whenever something this User can see may have changed: on each `change`,
 * and on each `ready` (the stream (re)connected, so anything fetched before
 * may be stale). `EventSource` reconnects by itself when the stream ends;
 * when the server refuses it, a 401 sends the page through sign-in (via
 * `api`), anything else is retried later.
 */
export function useLiveUpdates(refresh: () => void): LiveState {
  const [state, setState] = useState<LiveState>("connecting");
  const latest = useRef(refresh);
  latest.current = refresh;

  useEffect(() => {
    let source: EventSource | null = null;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const changed = () => {
      clearTimeout(settle);
      settle = setTimeout(() => latest.current(), SETTLE_MS);
    };

    const connect = () => {
      source = new EventSource("/api/updates");
      source.addEventListener("ready", () => {
        setState("connected");
        changed();
      });
      source.addEventListener("change", changed);
      source.addEventListener("error", () => {
        setState("connecting");
        if (source?.readyState !== EventSource.CLOSED || stopped) return;
        // Refused: find out why. A 401 reloads into sign-in.
        api.me().catch(() => {});
        retry = setTimeout(connect, RECONNECT_MS);
      });
    };
    connect();

    return () => {
      stopped = true;
      clearTimeout(settle);
      clearTimeout(retry);
      source?.close();
    };
  }, []);

  return state;
}

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type CalendarInfo, type EventInput, type Occurrence } from "./api.ts";
import { addDays, browserTimeZone, isoDate, parseIsoDate, startOfWeek } from "./dates.ts";
import { EventDialog, type DialogTarget } from "./EventDialog.tsx";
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
  const [calendars, setCalendars] = useState<Map<string, CalendarInfo>>(new Map());
  const [occurrences, setOccurrences] = useState<Occurrence[]>([]);
  const [dialog, setDialog] = useState<DialogTarget | null>(null);

  useEffect(() => {
    api.calendars().then((list) => setCalendars(new Map(list.map((c) => [c.id, c]))));
  }, []);

  const reload = useCallback(async () => {
    setOccurrences(await api.occurrences(weekStart, addDays(weekStart, 7), timeZone));
  }, [weekStart, timeZone]);

  useEffect(() => {
    reload();
  }, [reload]);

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
    if (dialog.kind === "new") await api.createEvent({ ...fields, timeZone });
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
      <main>
        <WeekView
          weekStart={weekStart}
          occurrences={occurrences}
          calendars={calendars}
          onCreate={(start, end) => setDialog({ kind: "new", start, end })}
          onOpen={open}
        />
      </main>
      {dialog && (
        <EventDialog
          key={dialog.kind === "edit" ? dialog.event.id : "new"}
          target={dialog}
          onSave={save}
          onDelete={dialog.kind === "edit" ? remove : undefined}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

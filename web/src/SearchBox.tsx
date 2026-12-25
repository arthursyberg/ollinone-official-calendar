import { useEffect, useRef, useState, type CSSProperties } from "react";
import { api, occurrenceKey, type CalendarInfo, type Occurrence } from "./api.ts";
import { formatDate, formatIsoDate, formatTime } from "./dates.ts";
import { Icon } from "./Icon.tsx";
import { t } from "./i18n.ts";

interface Props {
  calendars: Map<string, CalendarInfo>;
  /** The User picked a result (a repeating event's is its next occurrence). */
  onPick(occurrence: Occurrence): void;
}

type Found = { query: string; results: Occurrence[] } | { query: string; error: true };

/**
 * The header's search box (`GET /api/search`): Enter searches every
 * calendar the User can see, and the results drop down below it, upcoming
 * first. Escape or picking a result closes them.
 */
export function SearchBox({ calendars, onPick }: Props) {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const latest = useRef(0);
  const root = useRef<HTMLDivElement>(null);

  async function search() {
    const q = query.trim();
    if (!q) return setFound(null);
    const request = ++latest.current;
    try {
      const results = await api.search(q);
      if (request === latest.current) setFound({ query: q, results });
    } catch {
      if (request === latest.current) setFound({ query: q, error: true });
    }
  }

  function close() {
    latest.current++;
    setFound(null);
  }

  // A click elsewhere closes the results.
  useEffect(() => {
    if (!found) return;
    function onPointerDown(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) close();
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [found]);

  return (
    <div className="search" ref={root} onKeyDown={(e) => e.key === "Escape" && found && (e.preventDefault(), close())}>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          search();
        }}
      >
        <div className="search-field">
          <Icon name="search" size={16} />
          <input type="search" aria-label={t("search.label")} placeholder={t("search.placeholder")} value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} />
        </div>
      </form>
      {found && (
        <section className="search-results" role="region" aria-label={t("search.results")}>
          {"error" in found ? (
            <p className="empty">{t("search.failed")}</p>
          ) : found.results.length === 0 ? (
            <p className="empty">{t("search.none", { query: found.query })}</p>
          ) : (
            <ul>
              {found.results.map((o) => {
                const title = o.title || t("event.noTitle");
                const when = describeWhen(o);
                return (
                  <li key={occurrenceKey(o)}>
                    <button
                      type="button"
                      className="search-result"
                      style={{ "--c": calendars.get(o.calendarId)?.color ?? "#c4553b" } as CSSProperties}
                      aria-label={[title, when, o.location].filter(Boolean).join(", ")}
                      onClick={() => {
                        close();
                        onPick(o);
                      }}
                    >
                      <span className="swatch" aria-hidden />
                      <span className="search-title">{title}</span>{" "}
                      <span className="search-when">{when}</span>{" "}
                      {o.location && <span className="search-location">{o.location}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/** "Fri, Jul 3, 2026, 12:00 PM" (in the User's zone), or the date alone for an all-day one. */
function describeWhen(o: Occurrence): string {
  const day = { weekday: "short", month: "short", day: "numeric", year: "numeric" } as const;
  if (o.allDay) return formatIsoDate(o.start, day);
  const start = new Date(o.start);
  return t("search.when", { date: formatDate(start, day), time: formatTime(start) });
}

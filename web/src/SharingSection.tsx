import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { api, ApiError, type Person, type Share, type SharedRole } from "./api.ts";

export const ROLE_LABELS: Record<SharedRole, string> = {
  editor: "Make changes to events",
  viewer: "See all event details",
  freebusy: "See only free/busy",
};

const ROLES = Object.keys(ROLE_LABELS) as SharedRole[];

/**
 * The owner's sharing controls in a calendar's settings: who it's shared
 * with and as what, and adding people (found by autocomplete over the
 * Users who have opened Calendar). Changes apply at once.
 */
export function SharingSection({ calendarId }: { calendarId: string }) {
  const headingId = useId();
  const listId = useId();
  const [shares, setShares] = useState<Share[]>([]);
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<Person[]>([]);
  const [active, setActive] = useState(-1);
  const [role, setRole] = useState<SharedRole>("viewer");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.shares(calendarId).then(setShares, () => setMessage("Couldn't load who this calendar is shared with."));
  }, [calendarId]);

  useEffect(() => {
    const q = query.trim();
    if (q === "") return setSuggestions([]);
    let current = true;
    const timer = setTimeout(() => {
      api.people(q).then(
        (people) => {
          if (!current) return;
          // The one just picked needs no suggestion.
          setSuggestions(people.length === 1 && people[0]!.username === q ? [] : people);
          setActive(-1);
        },
        () => {},
      );
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  async function run(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
    } catch (err) {
      setMessage(failure);
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    const username = query.trim();
    if (username === "") return;
    try {
      await run(async () => {
        const share = await api.share(calendarId, username, role);
        setShares((list) => [...list.filter((s) => s.sub !== share.sub), share]);
        setQuery("");
      }, "Couldn't share. Try again.");
    } catch (err) {
      if (err instanceof ApiError && err.code === "unknown_user") {
        setMessage(`Calendar doesn't know ${username} yet: ${username} must open Calendar once before you can share with them.`);
      } else if (err instanceof ApiError && err.code === "invalid_share") {
        setMessage("You can't share a calendar with yourself.");
      }
    }
  }

  async function change(share: Share, next: SharedRole) {
    await run(async () => {
      const changed = await api.changeShare(calendarId, share.sub, next);
      setShares((list) => list.map((s) => (s.sub === changed.sub ? changed : s)));
    }, "Couldn't change access. Try again.").catch(() => {});
  }

  async function remove(share: Share) {
    await run(async () => {
      await api.unshare(calendarId, share.sub);
      setShares((list) => list.filter((s) => s.sub !== share.sub));
    }, "Couldn't stop sharing. Try again.").catch(() => {});
  }

  function pick(person: Person) {
    setQuery(person.username);
    setSuggestions([]);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" && suggestions.length > 0) {
      e.preventDefault();
      setActive((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp" && suggestions.length > 0) {
      e.preventDefault();
      setActive((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === "Enter") {
      // Not the settings form's submit.
      e.preventDefault();
      if (active >= 0 && suggestions[active]) pick(suggestions[active]);
      else add();
    } else if (e.key === "Escape" && suggestions.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setSuggestions([]);
    }
  }

  const open = suggestions.length > 0;

  return (
    <section className="sharing" aria-labelledby={headingId}>
      <h3 id={headingId}>Share with people</h3>
      {shares.length > 0 && (
        <ul className="shares">
          {shares.map((share) => (
            <li key={share.sub}>
              <span className="share-name">{share.username}</span>
              <select
                aria-label={`Role for ${share.username}`}
                value={share.role}
                disabled={busy}
                onChange={(e) => change(share, e.target.value as SharedRole)}
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
              <button type="button" className="icon" aria-label={`Stop sharing with ${share.username}`} disabled={busy} onClick={() => remove(share)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="share-add">
        <div className="autocomplete">
          <input
            role="combobox"
            aria-label="Share with"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listId}
            aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
            placeholder="Username"
            value={query}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {open && (
            <ul id={listId} role="listbox" className="suggestions">
              {suggestions.map((person, i) => (
                <li
                  key={person.sub}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(person)}
                >
                  {person.username}
                </li>
              ))}
            </ul>
          )}
        </div>
        <label>
          Permission
          <select value={role} onChange={(e) => setRole(e.target.value as SharedRole)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={add} disabled={busy || query.trim() === ""}>
          Share
        </button>
      </div>
      {message && (
        <p className="error" role="alert">
          {message}
        </p>
      )}
    </section>
  );
}

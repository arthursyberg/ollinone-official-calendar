import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { api, ApiError, RESPONSE_NAMES, type CalendarEvent, type Guest, type Person, type Proposal } from "./api.ts";
import { addDaysToIso, formatDate, formatIsoDate, formatTime } from "./dates.ts";

interface Props {
  /** The saved event, or null for a new one (then guests are `pending` usernames, invited on save). */
  event: CalendarEvent | null;
  pending?: string[];
  onPendingChange?(usernames: string[]): void;
  /** Whether the User may invite (the organizer's side, or a guest the organizer lets invite). */
  canInvite: boolean;
  /** The organizer's side: removes guests and decides on proposed times. */
  manage: boolean;
  /** A proposed time was accepted: the event moved. */
  onEventMoved?(): void;
}

/**
 * An event's guests with their answers (and, for the organizer's side,
 * proposed times to accept or decline), and inviting more by
 * autocomplete. Changes to a saved event apply at once.
 */
export function GuestsSection({ event, pending = [], onPendingChange, canInvite, manage, onEventMoved }: Props) {
  const headingId = useId();
  const [guests, setGuests] = useState<Guest[]>(event?.guests ?? []);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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

  async function invite(username: string): Promise<boolean> {
    if (!event) {
      if (!pending.includes(username)) onPendingChange?.([...pending, username]);
      return true;
    }
    try {
      await run(async () => {
        const guest = await api.invite(event.id, username);
        setGuests((list) => [...list.filter((g) => g.sub !== guest.sub), guest]);
      }, "Couldn't invite. Try again.");
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === "unknown_user") {
        setMessage(`Calendar doesn't know ${username} yet: ${username} must open Calendar once before you can invite them.`);
      } else if (err instanceof ApiError && err.code === "invalid_invitation") {
        setMessage("The organizer can't be a guest.");
      }
      return false;
    }
  }

  async function remove(guest: Guest) {
    if (!event) return;
    await run(async () => {
      await api.uninvite(event.id, guest.sub);
      setGuests((list) => list.filter((g) => g.sub !== guest.sub));
    }, "Couldn't remove the guest. Try again.").catch(() => {});
  }

  async function decide(guest: Guest, accept: boolean) {
    if (!event) return;
    await run(async () => {
      await api.decideProposal(event.id, guest.sub, accept);
      setGuests((list) => list.map((g) => (g.sub === guest.sub ? { ...g, proposal: null, response: accept ? "accepted" : g.response } : g)));
      if (accept) onEventMoved?.();
    }, "Couldn't answer the proposal. Try again.").catch(() => {});
  }

  return (
    <section className="guests" aria-labelledby={headingId}>
      <h3 id={headingId}>Guests</h3>
      {(guests.length > 0 || pending.length > 0) && (
        <ul className="guest-list" aria-label="Guest list">
          {guests.map((guest) => (
            <li key={guest.sub}>
              <span className="guest-name">{guest.username}</span>
              <span className="guest-response" data-response={guest.response}>
                {RESPONSE_NAMES[guest.response]}
              </span>
              {manage && (
                <button type="button" className="icon" aria-label={`Remove ${guest.username}`} disabled={busy} onClick={() => remove(guest)}>
                  ×
                </button>
              )}
              {guest.proposal && (
                <div className="proposal">
                  <span>Proposed {describeProposal(guest.proposal, event?.allDay ?? false)}</span>
                  {manage && (
                    <>
                      <button type="button" aria-label={`Accept ${guest.username}'s proposed time`} disabled={busy} onClick={() => decide(guest, true)}>
                        Accept
                      </button>
                      <button type="button" aria-label={`Decline ${guest.username}'s proposed time`} disabled={busy} onClick={() => decide(guest, false)}>
                        Decline
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
          {pending.map((username) => (
            <li key={username}>
              <span className="guest-name">{username}</span>
              <button
                type="button"
                className="icon"
                aria-label={`Remove ${username}`}
                onClick={() => onPendingChange?.(pending.filter((p) => p !== username))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {canInvite && <PeopleInput label="Invite" button="Invite" disabled={busy} onAdd={invite} />}
      {message && (
        <p className="error" role="alert">
          {message}
        </p>
      )}
    </section>
  );
}

/** A proposed time in words. */
export function describeProposal(proposal: Proposal, allDay: boolean): string {
  if (allDay) {
    const last = addDaysToIso(proposal.end, -1);
    return last > proposal.start ? `${formatIsoDate(proposal.start)} – ${formatIsoDate(last)}` : formatIsoDate(proposal.start);
  }
  const start = new Date(proposal.start);
  return `${formatDate(start, { weekday: "short", day: "numeric", month: "short" })}, ${formatTime(start)} – ${formatTime(new Date(proposal.end))}`;
}

/** A username field with autocomplete over the Users who have opened Calendar. */
function PeopleInput({ label, button, disabled, onAdd }: { label: string; button: string; disabled: boolean; onAdd(username: string): Promise<boolean> }) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<Person[]>([]);
  const [active, setActive] = useState(-1);

  useEffect(() => {
    const q = query.trim();
    if (q === "") return setSuggestions([]);
    let current = true;
    const timer = setTimeout(() => {
      api.people(q).then(
        (people) => {
          if (!current) return;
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

  async function add() {
    const username = query.trim();
    if (username === "") return;
    if (await onAdd(username)) setQuery("");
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
      // Not the event form's submit.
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
    <div className="guest-add">
      <div className="autocomplete">
        <input
          role="combobox"
          aria-label={label}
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
      <button type="button" onClick={add} disabled={disabled || query.trim() === ""}>
        {button}
      </button>
    </div>
  );
}

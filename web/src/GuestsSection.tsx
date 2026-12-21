import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { api, ApiError, responseName, type CalendarEvent, type EmailGuest, type Guest, type Person, type Proposal } from "./api.ts";
import { features } from "./features.ts";
import { addDaysToIso, formatDate, formatIsoDate, formatTime } from "./dates.ts";
import { t } from "./i18n.ts";

interface Props {
  /** The saved event, or null for a new one (then guests are `pending` usernames, invited on save). */
  event: CalendarEvent | null;
  pending?: string[];
  onPendingChange?(usernames: string[]): void;
  /** For a new event: email addresses of guests outside the Hub, invited on save. */
  pendingEmails?: string[];
  onPendingEmailsChange?(emails: string[]): void;
  /** Whether the User may invite (the organizer's side, or a guest the organizer lets invite). */
  canInvite: boolean;
  /** The organizer's side: removes guests and decides on proposed times. */
  manage: boolean;
  /** A proposed time was accepted: the event moved. */
  onEventMoved?(): void;
  /** Offers Find a time over the guests listed (usernames, saved and pending). */
  onFindTime?(usernames: string[]): void;
}

/**
 * An event's guests with their answers (and, for the organizer's side,
 * proposed times to accept or decline), and inviting more by
 * autocomplete, or by email (guests outside the Hub) when the Admin set up
 * mail. Changes to a saved event apply at once.
 */
export function GuestsSection({ event, pending = [], onPendingChange, pendingEmails = [], onPendingEmailsChange, canInvite, manage, onEventMoved, onFindTime }: Props) {
  const headingId = useId();
  const [guests, setGuests] = useState<Guest[]>(event?.guests ?? []);
  const [emailGuests, setEmailGuests] = useState<EmailGuest[]>(event?.emailGuests ?? []);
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
      }, t("guests.inviteFailed"));
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === "unknown_user") {
        setMessage(t("guests.unknownUser", { username }));
      } else if (err instanceof ApiError && err.code === "invalid_invitation") {
        setMessage(t("guests.organizerNotGuest"));
      }
      return false;
    }
  }

  async function inviteEmail(email: string): Promise<boolean> {
    if (!EMAIL.test(email)) {
      setMessage(t("guests.invalidEmail"));
      return false;
    }
    const address = email.toLowerCase();
    if (!event) {
      if (!pendingEmails.includes(address)) onPendingEmailsChange?.([...pendingEmails, address]);
      setMessage(null);
      return true;
    }
    try {
      await run(async () => {
        const guest = await api.inviteEmail(event.id, address);
        setEmailGuests((list) => [...list.filter((g) => g.id !== guest.id), guest]);
      }, t("guests.inviteFailed"));
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === "invalid_invitation") setMessage(t("guests.invalidEmail"));
      else if (err instanceof ApiError && err.code === "too_many_guests") setMessage(t("guests.tooManyEmail"));
      return false;
    }
  }

  async function removeEmail(guest: EmailGuest) {
    if (!event) return;
    await run(async () => {
      await api.uninviteEmail(event.id, guest.id);
      setEmailGuests((list) => list.filter((g) => g.id !== guest.id));
    }, t("guests.removeFailed")).catch(() => {});
  }

  async function remove(guest: Guest) {
    if (!event) return;
    await run(async () => {
      await api.uninvite(event.id, guest.sub);
      setGuests((list) => list.filter((g) => g.sub !== guest.sub));
    }, t("guests.removeFailed")).catch(() => {});
  }

  async function decide(guest: Guest, accept: boolean) {
    if (!event) return;
    await run(async () => {
      await api.decideProposal(event.id, guest.sub, accept);
      setGuests((list) => list.map((g) => (g.sub === guest.sub ? { ...g, proposal: null, response: accept ? "accepted" : g.response } : g)));
      if (accept) onEventMoved?.();
    }, t("guests.decideFailed")).catch(() => {});
  }

  return (
    <section className="guests" aria-labelledby={headingId}>
      <h3 id={headingId}>{t("guests.heading")}</h3>
      {(guests.length > 0 || pending.length > 0 || emailGuests.length > 0 || pendingEmails.length > 0) && (
        <ul className="guest-list" aria-label={t("guests.list")}>
          {guests.map((guest) => (
            <li key={guest.sub}>
              <span className="guest-name">{guest.username}</span>
              <span className="guest-response" data-response={guest.response}>
                {responseName(guest.response)}
              </span>
              {guest.message && <span className="guest-message">{t("guests.message", { message: guest.message })}</span>}
              {manage && (
                <button type="button" className="icon" aria-label={t("guests.remove", { username: guest.username })} disabled={busy} onClick={() => remove(guest)}>
                  ×
                </button>
              )}
              {guest.proposal && (
                <div className="proposal">
                  <span>{t("guests.proposed", { when: describeProposal(guest.proposal, event?.allDay ?? false) })}</span>
                  {manage && (
                    <>
                      <button type="button" aria-label={t("guests.acceptFor", { username: guest.username })} disabled={busy} onClick={() => decide(guest, true)}>
                        {t("guests.accept")}
                      </button>
                      <button type="button" aria-label={t("guests.declineFor", { username: guest.username })} disabled={busy} onClick={() => decide(guest, false)}>
                        {t("guests.decline")}
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
          {emailGuests.map((guest) => (
            <li key={guest.id} data-email-guest>
              <span className="guest-name">{guest.email}</span>
              <span className="guest-response" data-response={guest.response}>
                {responseName(guest.response)}
              </span>
              {manage && (
                <button type="button" className="icon" aria-label={t("guests.remove", { username: guest.email })} disabled={busy} onClick={() => removeEmail(guest)}>
                  ×
                </button>
              )}
            </li>
          ))}
          {pendingEmails.map((email) => (
            <li key={email} data-email-guest>
              <span className="guest-name">{email}</span>
              <button
                type="button"
                className="icon"
                aria-label={t("guests.remove", { username: email })}
                onClick={() => onPendingEmailsChange?.(pendingEmails.filter((p) => p !== email))}
              >
                ×
              </button>
            </li>
          ))}
          {pending.map((username) => (
            <li key={username}>
              <span className="guest-name">{username}</span>
              <button
                type="button"
                className="icon"
                aria-label={t("guests.remove", { username })}
                onClick={() => onPendingChange?.(pending.filter((p) => p !== username))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {manage && onFindTime && (guests.length > 0 || pending.length > 0) && (
        <button type="button" className="find-time-open" onClick={() => onFindTime([...guests.map((g) => g.username), ...pending])}>
          {t("findTime.open")}
        </button>
      )}
      {canInvite && <PeopleInput label={t("guests.invite")} button={t("guests.invite")} disabled={busy} onAdd={invite} />}
      {canInvite && features.mail && <EmailInput disabled={busy} onAdd={inviteEmail} />}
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
    return last > proposal.start ? t("event.range", { start: formatIsoDate(proposal.start), end: formatIsoDate(last) }) : formatIsoDate(proposal.start);
  }
  const start = new Date(proposal.start);
  return t("eventDetails.timed", { date: formatDate(start, { weekday: "short", day: "numeric", month: "short" }), start: formatTime(start), end: formatTime(new Date(proposal.end)) });
}

/** Roughly an email address; the server has the final say. */
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

/** Invite someone outside the Hub by email (shown only when mail is set up). */
function EmailInput({ disabled, onAdd }: { disabled: boolean; onAdd(email: string): Promise<boolean> }) {
  const hintId = useId();
  const [email, setEmail] = useState("");

  async function add() {
    const value = email.trim();
    if (value === "") return;
    if (await onAdd(value)) setEmail("");
  }

  return (
    <div className="guest-add guest-add-email">
      <input
        type="email"
        aria-label={t("guests.inviteEmailLabel")}
        aria-describedby={hintId}
        placeholder={t("guests.email")}
        value={email}
        autoComplete="off"
        onChange={(e) => setEmail(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            // Not the event form's submit.
            e.preventDefault();
            add();
          }
        }}
      />
      <button type="button" onClick={add} disabled={disabled || email.trim() === ""}>
        {t("guests.inviteEmail")}
      </button>
      <p id={hintId} className="hint">
        {t("guests.emailHint")}
      </p>
    </div>
  );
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
          placeholder={t("guests.username")}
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

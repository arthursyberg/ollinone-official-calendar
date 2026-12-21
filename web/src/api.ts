/**
 * The JSON API under /api/ (see src/api/ on the server). Every call goes
 * through `call`, which sends the browser back through sign-in when the
 * session has ended.
 */
import { t } from "./i18n.ts";

export interface CalendarInfo {
  id: string;
  name: string;
  color: string;
  description: string;
  isDefault: boolean;
  /** Hidden from this User's views. */
  hidden: boolean;
  role: Role;
  /** Null once the owner was erased and no editor took it over ("deleted user"). */
  owner: Person | null;
}

/** What to show for someone who may have been erased (User Deletion). */
export function personName(person: Person | null | undefined): string {
  return person ? person.username : t("person.deleted");
}

export type SharedRole = "editor" | "viewer" | "freebusy";
export type Role = "owner" | SharedRole;

export interface Person {
  sub: string;
  username: string;
}

export interface Share extends Person {
  role: SharedRole;
}

/** Whether the User may create, change and delete the calendar's events (owners and editors). */
export function canEditEvents(calendar: CalendarInfo | undefined): boolean {
  return calendar?.role === "owner" || calendar?.role === "editor";
}

export interface CalendarInput {
  name?: string;
  color?: string;
  description?: string;
  hidden?: boolean;
  isDefault?: true;
}

/** Colors offered for calendars (the server's CALENDAR_COLORS). */
export const CALENDAR_COLORS = ["#4f6bed", "#0b8043", "#d50000", "#f4511e", "#8e24aa", "#039be5", "#e67c73", "#616161"];

export type ShowAs = "busy" | "free";
export type Visibility = "default" | "public" | "private";
/** An ordinary event, or the calendar owner's out of office or focus time (src/away.ts on the server). */
export type EventKind = "event" | "outOfOffice" | "focusTime";

export interface CalendarEvent {
  id: string;
  calendarId: string;
  title: string;
  /** All-day: `start` and `end` are `YYYY-MM-DD`, the end exclusive. Otherwise RFC 3339 instants. */
  allDay: boolean;
  start: string;
  end: string;
  timeZone: string;
  endTimeZone: string;
  location: string;
  description: string;
  showAs: ShowAs;
  visibility: Visibility;
  /** The iCalendar RRULE of a repeating event (`FREQ=WEEKLY;BYDAY=MO`), null for a one-off. */
  rrule: string | null;
  kind: EventKind;
  /** Out of office: what invitations during it are declined with. */
  declineMessage: string;
  /** Focus time: hold back pushes while it lasts. */
  silenceNotifications: boolean;
  /** Who created it; null once they were erased ("deleted user"). */
  createdBy: Person | null;
  /** Set when this is one occurrence of a repeating event: the start its rule gave it, which names it. */
  originalStart?: string;
  /**
   * A whole repeating event's cancelled and changed occurrences (not on one
   * occurrence). Sent back unchanged, they put the series back as it was.
   */
  exceptions?: { originalStart: string; cancelled: boolean; changes: Record<string, unknown> }[];
  /** The owner of the event's calendar; null for "deleted user". */
  organizer: Person | null;
  guestPermissions: GuestPermissions;
  /** The guests the User may see (src/api/invitations.ts on the server). */
  guests: Guest[];
  /** Set when the User is a guest. */
  invitation?: { response: GuestResponse; hidden: boolean };
  /** Guests outside the Hub, invited by email (only when mail is set up; `features.mail`). */
  emailGuests: EmailGuest[];
}

/** A guest outside the Hub: an email address and their answer (given through their emailed link). */
export interface EmailGuest {
  id: string;
  email: string;
  response: GuestResponse;
}

/** A guest's answer; `needsAction` is unanswered, `tentative` maybe. */
export type GuestResponse = "needsAction" | "accepted" | "declined" | "tentative";

export interface GuestPermissions {
  seeGuests: boolean;
  invite: boolean;
  modify: boolean;
}

/** A proposed new time; for a repeating event `occurrence` names the occurrence (its original start). */
export interface Proposal {
  start: string;
  end: string;
  occurrence?: string;
}

export interface Guest extends Person {
  response: GuestResponse;
  /** What the answer came with: the guest's out-of-office message when it declined the invitation. */
  message: string | null;
  /** Shown to the organizer's side and the guest who proposed it. */
  proposal: Proposal | null;
}

export function responseName(response: GuestResponse): string {
  return t(`response.${response}`);
}

/** What a view says about an invitation besides its title (nothing once accepted). */
export function invitationNote(o: Occurrence): string | undefined {
  switch (o.invitation?.response) {
    case "needsAction":
      return t("invitation.notAnswered");
    case "declined":
      return t("invitation.declined");
    case "tentative":
      return t("invitation.maybe");
    default:
      return undefined;
  }
}

/** What a view says about out of office and focus time besides the title. */
export function kindNote(o: Occurrence): string | undefined {
  return o.kind === "event" ? undefined : t(`kind.${o.kind}`);
}

/** Whether the User may drag or resize this occurrence: an editable calendar's, and not an invitation. */
export function canEditOccurrence(o: Occurrence, calendars: Map<string, CalendarInfo>): boolean {
  return !o.invitation && canEditEvents(calendars.get(o.calendarId));
}

/** Which occurrences of a repeating event an edit or delete means. */
export type Scope = "this" | "following" | "all";

/** One occurrence of a repeating event and the scope of a change to it. */
export interface OccurrenceTarget {
  occurrence: string;
  scope: Scope;
}

/** A key unique among a range's occurrences (one repeating event has many). */
export function occurrenceKey(o: Occurrence): string {
  return o.originalStart ? `${o.eventId}@${o.originalStart}` : o.eventId;
}

function eventPath(id: string, query?: Record<string, string>): string {
  return `/events/${encodeURIComponent(id)}${query ? `?${new URLSearchParams(query)}` : ""}`;
}

export interface Occurrence {
  eventId: string;
  calendarId: string;
  title: string;
  allDay: boolean;
  start: string;
  end: string;
  timeZone: string;
  endTimeZone: string;
  location: string;
  showAs: ShowAs;
  visibility: Visibility;
  kind: EventKind;
  /** For an occurrence of a repeating event: the start its rule gave it (pass it to `api.event` and edits). */
  originalStart?: string;
  /** The User may see only that this time is busy: no title, location or eventId. */
  busyOnly?: true;
  /** The User is invited: shown on their default calendar, with their answer. */
  invitation?: { response: GuestResponse };
}

export type EventInput = Partial<Omit<CalendarEvent, "id" | "organizer" | "guests" | "invitation" | "guestPermissions" | "emailGuests">> & {
  guestPermissions?: Partial<GuestPermissions>;
  /** For a new event: usernames to invite. */
  guests?: string[];
  /** For a new event: email addresses of guests outside the Hub to invite. */
  emailGuests?: string[];
};

/** A guest quick add read: as typed, and the User Calendar knows by that username (null: nobody). */
export interface QuickAddGuest {
  name: string;
  sub: string | null;
  username: string | null;
}

/** Quick add's reading of a line of text (`src/api/quick-add.ts`): event fields ready to create, plus guests. */
export interface QuickAddDraft {
  title: string;
  allDay: boolean;
  start: string;
  end: string;
  timeZone: string;
  endTimeZone: string;
  location: string;
  rrule: string | null;
  guests: QuickAddGuest[];
}

export interface Me {
  sub: string;
  username: string;
  /** The IANA zone the User sees everything in. */
  timeZone: string;
}

/** The User's view settings (src/settings.ts on the server). Days count from Sunday (0). */
export interface ViewSettings {
  weekStart: number;
  showWeekends: boolean;
  /** `HH:MM`; `end` may be `24:00`. */
  workingHours: { start: string; end: string; days: number[] };
  secondTimeZone: string | null;
  customDays: number;
  /** Whether other Users see the User's busy times and working hours in Find a time. */
  shareFreeBusy: boolean;
}

/** One person in Find a time (src/api/free-busy.ts on the server); `hidden`: they keep their free/busy to themselves. */
export interface PersonFreeBusy {
  sub: string;
  username: string;
  hidden: boolean;
  timeZone: string | null;
  workingHours: ViewSettings["workingHours"] | null;
  busy: { start: string; end: string }[] | null;
}

export interface FreeBusyAnswer {
  /** The signed-in User first. */
  people: PersonFreeBusy[];
  suggestions: { start: string; end: string }[];
}

/** A to-do (src/tasks.ts on the server). Due date and time float with the User: no time zone. */
export interface Task {
  id: string;
  title: string;
  notes: string;
  /** `YYYY-MM-DD`, or null. */
  dueDate: string | null;
  /** `HH:MM`, only with a date. */
  dueTime: string | null;
  completed: boolean;
  completedAt: string | null;
}

export type TaskInput = Partial<Pick<Task, "title" | "notes" | "dueDate" | "dueTime" | "completed">>;

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/**
 * Offline: the last answer came from the service worker's copy
 * (web/public/sw.js marks those) or couldn't be had at all.
 */
let offline = false;
const offlineListeners = new Set<() => void>();

function setOffline(value: boolean) {
  if (value === offline) return;
  offline = value;
  for (const listener of offlineListeners) listener();
}

/** For `useSyncExternalStore`: whether Calendar is showing its offline copy. */
export const offlineState = {
  subscribe(listener: () => void) {
    offlineListeners.add(listener);
    return () => offlineListeners.delete(listener);
  },
  get: () => offline,
};

/** Set once sign-out is under way: its navigation must not be cut short. */
let signingOut = false;

/**
 * Called as the User submits sign-out. Ending the session ends the live
 * updates stream, and the refetch that follows is answered 401 before the
 * browser has left for the Hub's end-session; reloading then would cancel
 * that trip and leave the User signed in at the Hub.
 */
export function signOutStarted(): void {
  signingOut = true;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
    });
  } catch {
    setOffline(true);
    throw new ApiError(0, "offline");
  }
  setOffline(res.headers.has("x-calendar-offline"));
  if (res.status === 401) {
    // The session ended: reloading sends the browser through sign-in
    // (unless the User is signing out, and already on their way).
    if (!signingOut) window.location.reload();
    throw new ApiError(401, "sign_in_required");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? "error");
  return data as T;
}

export const api = {
  me: () => call<Person>("GET", "/me"),
  calendars: () => call<{ calendars: CalendarInfo[] }>("GET", "/calendars").then((r) => r.calendars),
  createCalendar: (input: CalendarInput & { name: string }) => call<CalendarInfo>("POST", "/calendars", input),
  updateCalendar: (id: string, changes: CalendarInput) => call<CalendarInfo>("PATCH", `/calendars/${encodeURIComponent(id)}`, changes),
  reorderCalendars: (ids: string[]) => call<void>("PUT", "/calendars/order", { ids }),
  deleteCalendar: (id: string) => call<void>("DELETE", `/calendars/${encodeURIComponent(id)}`),
  occurrences: (start: Date, end: Date, timeZone: string) =>
    call<{ occurrences: Occurrence[] }>(
      "GET",
      `/occurrences?${new URLSearchParams({ start: start.toISOString(), end: end.toISOString(), timeZone })}`,
    ).then((r) =>
      // Busy blocks come without id or title: give them a key and a label every view can show.
      r.occurrences.map((o, i) => (o.busyOnly ? { ...o, eventId: `busy-${i}`, title: t("event.busy") } : o)),
    ),
  /** An event, or with `occurrence` one occurrence of a repeating event. */
  event: (id: string, occurrence?: string) => call<CalendarEvent>("GET", eventPath(id, occurrence ? { occurrence } : undefined)),
  createEvent: (input: EventInput) => call<CalendarEvent>("POST", "/events", input),
  /** Reads plain language into a draft event; saves nothing. */
  quickAdd: (text: string) => call<QuickAddDraft>("POST", "/quick-add", { text }),
  /** With a target, changes that occurrence of a repeating event, it and the following ones, or all. */
  updateEvent: (id: string, changes: EventInput, target?: OccurrenceTarget) =>
    call<CalendarEvent>("PATCH", eventPath(id, target && { ...target }), changes),
  /** Copies the event (a repeating one whole). */
  duplicateEvent: (id: string) => call<CalendarEvent>("POST", `${eventPath(id)}/duplicate`, {}),
  deleteEvent: (id: string, target?: OccurrenceTarget) => call<void>("DELETE", eventPath(id, target && { ...target })),
  /** Invites `username`; rejects with `unknown_user` if they never opened Calendar. */
  invite: (eventId: string, username: string) => call<Guest>("POST", `${eventPath(eventId)}/guests`, { username }),
  uninvite: (eventId: string, sub: string) => call<void>("DELETE", `${eventPath(eventId)}/guests/${encodeURIComponent(sub)}`),
  /** Invites a guest outside the Hub by email (they get a link to answer). */
  inviteEmail: (eventId: string, email: string) => call<EmailGuest>("POST", `${eventPath(eventId)}/guests`, { email }),
  uninviteEmail: (eventId: string, guestId: string) => call<void>("DELETE", `${eventPath(eventId)}/email-guests/${encodeURIComponent(guestId)}`),
  /** The User's answer to an invitation; `hidden` (declined only) removes it from their views. */
  respond: (eventId: string, answer: { response?: Exclude<GuestResponse, "needsAction">; hidden?: boolean }) =>
    call<{ response: GuestResponse; hidden: boolean }>("PATCH", `${eventPath(eventId)}/invitation`, answer),
  propose: (eventId: string, proposal: Proposal) => call<Guest>("PUT", `${eventPath(eventId)}/proposal`, proposal),
  withdrawProposal: (eventId: string) => call<void>("DELETE", `${eventPath(eventId)}/proposal`),
  /** The organizer's side accepts (the event moves) or declines a guest's proposal. */
  decideProposal: (eventId: string, sub: string, accept: boolean) =>
    call<CalendarEvent>("POST", `${eventPath(eventId)}/guests/${encodeURIComponent(sub)}/proposal`, { accept }),
  updateMe: (changes: { timeZone: string }) => call<Me>("PATCH", "/me", changes),
  shares: (calendarId: string) =>
    call<{ shares: Share[] }>("GET", `/calendars/${encodeURIComponent(calendarId)}/shares`).then((r) => r.shares),
  /** Shares with `username`, or changes their role. Rejects with `unknown_user` if they never opened Calendar. */
  share: (calendarId: string, username: string, role: SharedRole) =>
    call<Share>("POST", `/calendars/${encodeURIComponent(calendarId)}/shares`, { username, role }),
  changeShare: (calendarId: string, sub: string, role: SharedRole) =>
    call<Share>("PUT", `/calendars/${encodeURIComponent(calendarId)}/shares/${encodeURIComponent(sub)}`, { role }),
  /** Removes a share; with the User's own sub, leaves the calendar. */
  unshare: (calendarId: string, sub: string) =>
    call<void>("DELETE", `/calendars/${encodeURIComponent(calendarId)}/shares/${encodeURIComponent(sub)}`),
  people: (q: string) => call<{ people: Person[] }>("GET", `/people?${new URLSearchParams({ q })}`).then((r) => r.people),
  /** Events matching `q` across every calendar the User can see, one occurrence each (a repeating event's next), upcoming first. */
  search: (q: string) => call<{ results: Occurrence[] }>("GET", `/search?${new URLSearchParams({ q })}`).then((r) => r.results),
  /** Find a time: the User's and `usernames`' busy times in `start`-`end`, and slots of `minutes` that suit everyone. */
  freeBusy: (usernames: string[], start: Date, end: Date, minutes: number) =>
    call<FreeBusyAnswer>(
      "GET",
      `/free-busy?${new URLSearchParams({ users: usernames.join(","), start: start.toISOString(), end: end.toISOString(), duration: String(minutes) })}`,
    ),
  settings: () => call<ViewSettings>("GET", "/settings"),
  updateSettings: (changes: Partial<ViewSettings>) => call<ViewSettings>("PATCH", "/settings", changes),
  /** Every task, or with `from`/`to` (`YYYY-MM-DD`, half-open) only those due then. */
  tasks: (due?: { from: string; to: string }) =>
    call<{ tasks: Task[] }>("GET", `/tasks${due ? `?${new URLSearchParams(due)}` : ""}`).then((r) => r.tasks),
  createTask: (input: TaskInput) => call<Task>("POST", "/tasks", input),
  updateTask: (id: string, changes: TaskInput) => call<Task>("PATCH", `/tasks/${encodeURIComponent(id)}`, changes),
  deleteTask: (id: string) => call<void>("DELETE", `/tasks/${encodeURIComponent(id)}`),
  /** The User's own reminders for an event (minutes before); `useDefault`: the calendar's defaults. */
  eventReminders: (id: string) => call<EventReminders>("GET", `${eventPath(id)}/reminders`),
  /** Sets them; `null` goes back to the calendar's defaults. */
  setEventReminders: (id: string, reminders: number[] | null) => call<EventReminders>("PUT", `${eventPath(id)}/reminders`, { reminders }),
  calendarReminders: (calendarId: string) =>
    call<{ reminders: number[] }>("GET", `/calendars/${encodeURIComponent(calendarId)}/reminders`).then((r) => r.reminders),
  setCalendarReminders: (calendarId: string, reminders: number[]) =>
    call<{ reminders: number[] }>("PUT", `/calendars/${encodeURIComponent(calendarId)}/reminders`, { reminders }).then((r) => r.reminders),
  devices: () => call<{ publicKey: string; devices: Device[] }>("GET", "/devices"),
  /** Registers this browser's push subscription (`PushSubscription.toJSON()`). */
  addDevice: (subscription: PushSubscriptionJSON, name: string) => call<Device>("POST", "/devices", { ...subscription, name }),
  removeDevice: (id: string) => call<void>("DELETE", `/devices/${encodeURIComponent(id)}`),
  bookingPages: () => call<{ bookingPages: BookingPage[] }>("GET", "/booking-pages").then((r) => r.bookingPages),
  createBookingPage: (input: BookingPageInput) => call<BookingPage>("POST", "/booking-pages", input),
  updateBookingPage: (id: string, changes: Partial<BookingPageInput>) => call<BookingPage>("PATCH", `/booking-pages/${encodeURIComponent(id)}`, changes),
  deleteBookingPage: (id: string) => call<void>("DELETE", `/booking-pages/${encodeURIComponent(id)}`),
  /** A new public link; the old one stops working. */
  resetBookingLink: (id: string) => call<BookingPage>("POST", `/booking-pages/${encodeURIComponent(id)}/reset-link`, {}),
  /** Pending and confirmed bookings that haven't ended, soonest first. */
  bookings: () => call<{ bookings: Booking[] }>("GET", "/bookings").then((r) => r.bookings),
  decideBooking: (id: string, approve: boolean) => call<Booking>("POST", `/bookings/${encodeURIComponent(id)}/${approve ? "approve" : "decline"}`, {}),
  notificationPreferences: () => call<NotificationPreferences>("GET", "/notification-preferences"),
  updateNotificationPreferences: (changes: Partial<NotificationPreferences>) =>
    call<NotificationPreferences>("PATCH", "/notification-preferences", changes),
};

/** Which kinds of notification the User gets. */
export interface NotificationPreferences {
  reminders: boolean;
  invitations: boolean;
  changes: boolean;
  answers: boolean;
}

/** A weekly availability window of a booking page: `day` as `Date#getDay`, times `HH:MM` on the page's zone. */
export interface BookingWindow {
  day: number;
  start: string;
  end: string;
}

/** A booking page (src/api/booking-pages.ts on the server). Durations, buffers and notice are minutes. */
export interface BookingPageInput {
  title: string;
  description: string;
  durations: number[];
  windows: BookingWindow[];
  timeZone: string;
  bufferBefore: number;
  bufferAfter: number;
  minimumNotice: number;
  horizonDays: number;
  /** Calendars whose busy time keeps slots off. */
  calendarIds: string[];
  /** Where bookings land; null: the default calendar. */
  calendarId: string | null;
  requiresApproval: boolean;
  enabled: boolean;
}

export interface BookingPage extends BookingPageInput {
  id: string;
  /** The public link. */
  url: string;
}

export interface Booking {
  id: string;
  pageId: string;
  pageTitle: string;
  start: string;
  end: string;
  name: string;
  email: string | null;
  note: string;
  status: "pending" | "confirmed";
  eventId: string | null;
}

export interface EventReminders {
  reminders: number[];
  useDefault: boolean;
}

/** A browser that gets the User's notifications. */
export interface Device {
  id: string;
  name: string;
  endpoint: string;
  createdAt: string;
  lastUsedAt: string | null;
}

/** A reminder that came due, as the live updates stream and Web Push carry it. */
export interface ReminderAlert {
  type: "reminder";
  title: string;
  body: string;
  url: string;
  tag: string;
  eventId: string;
  occurrence?: string;
  /** When the occurrence starts and ends (an all-day one: midnights in the User's zone). */
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  minutes: number;
}

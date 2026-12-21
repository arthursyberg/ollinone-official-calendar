import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { RESPONSES, type GuestResponse } from "../guests.ts";
import type { Invitations } from "../invitations.ts";
import { normalizeEmail } from "../outside-guests.ts";
import { formatDate, parseDate, parseInstant } from "../time.ts";
import { jsonBody, withTimes } from "./events.ts";

const NOT_FOUND = { error: "not_found" } as const;
const NOT_INVITED = { error: "not_invited" } as const;
const FORBIDDEN = { error: "forbidden" } as const;
const INVALID = { error: "invalid_invitation" } as const;

/**
 * Invitations to events (other Users as guests).
 *
 * The organizer is the owner of the event's calendar (event JSON
 * `organizer`, null for "deleted user"); its owner and editors are the
 * organizer side and manage guests. Event JSON also carries
 * `guestPermissions` `{ seeGuests, invite, modify }` (set in `POST` or
 * `PATCH /api/events/:id` by the organizer side, any of the three;
 * defaults true, true, false), `guests` `[{ sub, username, response,
 * message, proposal }]` (all of them for the calendar's members; for a guest only
 * themself unless `seeGuests`) and, for a guest, `invitation` `{ response,
 * hidden }`. `response` is `needsAction` (unanswered), `accepted`,
 * `declined` or `tentative` (maybe), for the whole series of a repeating
 * event. `message` is what the answer came with: the guest's out-of-office
 * message when it declined the invitation as they were invited (#21,
 * `src/away.ts`), cleared by their own answer; otherwise null. `proposal` is `{ start, end }` (plus `occurrence`, the original
 * start, for a repeating event) or null; only the organizer side and the
 * guest who made it see it.
 *
 * A guest sees the event in full (even private, even without access to its
 * calendar) on their own default calendar: occurrences carry that
 * `calendarId` and `invitation: { response }`; a hidden one is left out.
 * With `modify` they may `PATCH` it (not its calendar or the permissions);
 * they never delete it.
 *
 * - `POST /api/events/:id/guests` `{ username }`: invites (organizer side,
 *   or a guest with `invite`); answers the guest. 404 `unknown_user` when
 *   Calendar has never seen them, 400 `invalid_invitation` for the
 *   organizer or an out-of-office or focus-time event. Inviting someone again changes nothing.
 * - `DELETE /api/events/:id/guests/:sub`: uninvites (organizer side), 204.
 *
 * Guests outside the Hub (#18, `src/outside-guests.ts`), only when the
 * Admin set up SMTP (the browser's boot data says `mail`): event JSON
 * carries `emailGuests` `[{ id, email, response }]` (seen as `guests` is;
 * no proposals, no hiding). `POST /api/events` takes `emailGuests`
 * (addresses, or `{ email }` as listed; ignored when mail is off).
 *
 * - `POST /api/events/:id/guests` `{ email }`: invites by email (who may:
 *   as with `username`); the guest is emailed an invitation with their
 *   own answer link (`/rsvp/<token>`, see `src/rsvp.ts`). Answers
 *   `{ id, email, response }`; the address is lower-cased. 400
 *   `mail_not_set_up` without SMTP, `invalid_invitation` for a malformed
 *   address, `too_many_guests` past 100. Inviting again changes nothing.
 * - `DELETE /api/events/:id/email-guests/:guestId`: uninvites (organizer
 *   side; they're emailed), 204.
 * - `PATCH /api/events/:id/invitation` `{ response?, hidden? }`: the
 *   guest answers; `hidden: true` (only with `declined`) removes it from
 *   their views; answers `{ response, hidden }`. 404 `not_invited` for
 *   anyone not invited.
 * - `PUT /api/events/:id/proposal` `{ start, end, occurrence? }`: the guest
 *   proposes a new time (dates for an all-day event; a repeating event's
 *   proposal names the occurrence); answers their guest entry.
 *   `DELETE` withdraws it (204).
 * - `POST /api/events/:id/guests/:sub/proposal` `{ accept: boolean }`: the
 *   organizer side accepts (the event, or that occurrence alone, moves;
 *   the guest's answer becomes `accepted`) or declines it; answers the
 *   event (the occurrence for a repeating one). 404 when there's none.
 */
export function invitationRoutes(deps: { invitations: Invitations }): Hono<AuthEnv> {
  const { invitations } = deps;
  const routes = new Hono<AuthEnv>();

  routes.post("/events/:id/guests", async (c) => {
    const body = (await jsonBody(c)) as { username?: unknown; email?: unknown } | undefined;
    if (body?.email !== undefined) {
      const email = normalizeEmail(body.email);
      if (!email) return c.json(INVALID, 400);
      const result = await invitations.inviteEmail(c.get("user"), c.req.param("id"), email);
      if (result === "not-found") return c.json(NOT_FOUND, 404);
      if (result === "forbidden") return c.json(FORBIDDEN, 403);
      if (result === "mail-off") return c.json({ error: "mail_not_set_up" }, 400);
      if (result === "too-many") return c.json({ error: "too_many_guests" }, 400);
      if (result === "not-a-meeting") return c.json(INVALID, 400);
      return c.json(result);
    }
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    if (username === "") return c.json(INVALID, 400);
    const result = await invitations.invite(c.get("user"), c.req.param("id"), username);
    if (result === "not-found") return c.json(NOT_FOUND, 404);
    if (result === "forbidden") return c.json(FORBIDDEN, 403);
    if (result === "unknown-user") return c.json({ error: "unknown_user" }, 404);
    if (result === "organizer" || result === "not-a-meeting") return c.json(INVALID, 400);
    return c.json(result);
  });

  routes.delete("/events/:id/guests/:sub", async (c) => {
    const result = await invitations.uninvite(c.get("user"), c.req.param("id"), c.req.param("sub"));
    if (result === "not-found") return c.json(NOT_FOUND, 404);
    if (result === "forbidden") return c.json(FORBIDDEN, 403);
    return c.body(null, 204);
  });

  routes.delete("/events/:id/email-guests/:guestId", async (c) => {
    const result = await invitations.uninviteEmail(c.get("user"), c.req.param("id"), c.req.param("guestId"));
    if (result === "not-found") return c.json(NOT_FOUND, 404);
    if (result === "forbidden") return c.json(FORBIDDEN, 403);
    return c.body(null, 204);
  });

  routes.patch("/events/:id/invitation", async (c) => {
    const body = (await jsonBody(c)) as { response?: unknown; hidden?: unknown } | undefined;
    if (!body || typeof body !== "object") return c.json(INVALID, 400);
    if (body.response !== undefined && (!RESPONSES.includes(body.response as never) || body.response === "needsAction")) return c.json(INVALID, 400);
    if (body.hidden !== undefined && typeof body.hidden !== "boolean") return c.json(INVALID, 400);
    const result = await invitations.respond(c.get("user"), c.req.param("id"), {
      response: body.response as GuestResponse | undefined,
      hidden: body.hidden as boolean | undefined,
    });
    if (result === "not-invited") return c.json(NOT_INVITED, 404);
    if (result === "invalid") return c.json(INVALID, 400);
    return c.json(result);
  });

  routes.put("/events/:id/proposal", async (c) => {
    const body = (await jsonBody(c)) as { start?: unknown; end?: unknown; occurrence?: unknown } | undefined;
    const startDate = parseDate(body?.start);
    const endDate = parseDate(body?.end);
    const start = startDate ?? parseInstant(body?.start);
    const end = endDate ?? parseInstant(body?.end);
    const occurrence = body?.occurrence === undefined ? undefined : (parseInstant(body.occurrence) ?? parseDate(body.occurrence));
    if (!start || !end || occurrence === null || (startDate === null) !== (endDate === null)) return c.json(INVALID, 400);
    const result = await invitations.propose(c.get("user"), c.req.param("id"), {
      start,
      end,
      ...(occurrence ? { occurrence } : {}),
      dates: startDate !== null,
    });
    if (result === "not-invited") return c.json(NOT_INVITED, 404);
    if (result === "invalid") return c.json(INVALID, 400);
    return c.json(guestJson(result, startDate !== null));
  });

  routes.delete("/events/:id/proposal", async (c) => {
    const result = await invitations.withdraw(c.get("user"), c.req.param("id"));
    if (result === "not-invited") return c.json(NOT_INVITED, 404);
    return c.body(null, 204);
  });

  routes.post("/events/:id/guests/:sub/proposal", async (c) => {
    const body = (await jsonBody(c)) as { accept?: unknown } | undefined;
    if (typeof body?.accept !== "boolean") return c.json(INVALID, 400);
    const result = await invitations.decide(c.get("user"), c.req.param("id"), c.req.param("sub"), body.accept);
    if (result === "not-found") return c.json(NOT_FOUND, 404);
    if (result === "forbidden") return c.json(FORBIDDEN, 403);
    if (result === "invalid") return c.json({ error: "invalid_event" }, 400);
    return c.json(withTimes(result));
  });

  return routes;
}

/** A guest entry as JSON; an all-day event's proposal times are dates. */
function guestJson<G extends { proposal: { start: Date; end: Date; occurrence?: Date } | null }>(guest: G, allDay: boolean) {
  if (!allDay || !guest.proposal) return guest;
  const { start, end, occurrence } = guest.proposal;
  return { ...guest, proposal: { start: formatDate(start), end: formatDate(end), ...(occurrence ? { occurrence: formatDate(occurrence) } : {}) } };
}

export { guestJson };

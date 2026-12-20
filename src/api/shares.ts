import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseSharedRole, type Calendars } from "../calendars.ts";
import { jsonBody } from "./events.ts";

const NOT_FOUND = { error: "not_found" } as const;
const FORBIDDEN = { error: "forbidden" } as const;
const INVALID = { error: "invalid_share" } as const;

/**
 * `/api/calendars/:id/shares`: who else a calendar is shared with.
 *
 * Share JSON: `{ sub, username, role }`, `role` `editor|viewer|freebusy`.
 * Only the owner lists (`GET /` → `{ shares }`), adds (`POST /` with
 * `{ username, role }`, which also changes the role of someone already
 * there; 404 `unknown_user` when Calendar has never seen that username:
 * they must open Calendar once) and changes (`PUT /:sub` with `{ role }`).
 * `DELETE /:sub` removes a share (204); a recipient may delete their own,
 * which is leaving the calendar. Others who can see the calendar get 403
 * `forbidden`; those who can't, 404.
 */
export function shareRoutes(deps: { calendars: Calendars }): Hono<AuthEnv> {
  const { calendars } = deps;
  const routes = new Hono<AuthEnv>();

  routes.get("/:id/shares", async (c) => {
    const result = await calendars.shares(c.get("user"), c.req.param("id"));
    if (result === "not-found") return c.json(NOT_FOUND, 404);
    if (result === "forbidden") return c.json(FORBIDDEN, 403);
    return c.json({ shares: result });
  });

  routes.post("/:id/shares", async (c) => {
    const body = (await jsonBody(c)) as { username?: unknown; role?: unknown } | undefined;
    const role = parseSharedRole(body?.role);
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    if (!role || username === "") return c.json(INVALID, 400);
    const result = await calendars.share(c.get("user"), c.req.param("id"), username, role);
    if (result === "not-found") return c.json(NOT_FOUND, 404);
    if (result === "forbidden") return c.json(FORBIDDEN, 403);
    if (result === "unknown-user") return c.json({ error: "unknown_user" }, 404);
    if (result === "self") return c.json(INVALID, 400);
    return c.json(result);
  });

  routes.put("/:id/shares/:sub", async (c) => {
    const body = (await jsonBody(c)) as { role?: unknown } | undefined;
    const role = parseSharedRole(body?.role);
    if (!role) return c.json(INVALID, 400);
    const result = await calendars.changeShare(c.get("user"), c.req.param("id"), c.req.param("sub"), role);
    if (result === "not-found") return c.json(NOT_FOUND, 404);
    if (result === "forbidden") return c.json(FORBIDDEN, 403);
    return c.json(result);
  });

  routes.delete("/:id/shares/:sub", async (c) => {
    const result = await calendars.unshare(c.get("user"), c.req.param("id"), c.req.param("sub"));
    if (result === "not-found") return c.json(NOT_FOUND, 404);
    if (result === "forbidden") return c.json(FORBIDDEN, 403);
    return c.body(null, 204);
  });

  return routes;
}

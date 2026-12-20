import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseNewDevice, type Devices } from "../devices.ts";
import { jsonBody } from "./events.ts";

/**
 * `/api/devices`: the browsers that get the User's notifications.
 *
 * `GET` → `{ publicKey, devices: [{ id, name, endpoint, createdAt,
 * lastUsedAt }] }`, oldest first; `publicKey` is the VAPID key to
 * subscribe with (`pushManager.subscribe({ applicationServerKey })`).
 * `POST` with `PushSubscription.toJSON()` plus a `name` (`{ endpoint,
 * keys: { p256dh, auth }, name }`) registers the browser (201; again for
 * the same endpoint updates it); anything but an https endpoint with a
 * P-256 key and a 16-byte secret is 400 `invalid_device`. `DELETE
 * /api/devices/:id` removes one (204; 404 if it isn't the User's).
 */
export function deviceRoutes(deps: { devices: Devices; publicKey: string }): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();

  routes.get("/", async (c) => c.json({ publicKey: deps.publicKey, devices: await deps.devices.list(c.get("user")) }));

  routes.post("/", async (c) => {
    const input = parseNewDevice(await jsonBody(c));
    if (!input) return c.json({ error: "invalid_device" }, 400);
    return c.json(await deps.devices.register(c.get("user"), input), 201);
  });

  routes.delete("/:id", async (c) => {
    if (!(await deps.devices.remove(c.get("user"), c.req.param("id")))) return c.json({ error: "not_found" }, 404);
    return c.body(null, 204);
  });

  return routes;
}

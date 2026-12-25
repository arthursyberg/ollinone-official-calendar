import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import type { People } from "../people.ts";

/**
 * `/api/people`: autocomplete over the Users Calendar knows.
 *
 * `GET /?q=be` → `{ people: [{ sub, username }] }`, others whose username
 * starts with `q` (any case), alphabetically, at most 10. Someone who has
 * never opened Calendar can't be found: they must open it once.
 */
export function peopleRoutes(deps: { people: People }): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.get("/", async (c) => {
    const q = (c.req.query("q") ?? "").slice(0, 200);
    return c.json({ people: await deps.people.search(c.get("user"), q) });
  });
  return routes;
}

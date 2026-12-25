import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import type { Search } from "../search.ts";
import { withTimes } from "./events.ts";

const MAX_QUERY = 200;

/**
 * `GET /api/search?q=` searches the events of every calendar the User can
 * see: each word of `q` must appear (ignoring case) in the title, location
 * or description. Answers `{ results }`, occurrences shaped as in
 * `/api/occurrences` (see `src/api/events.ts`), one per event. A blank `q`,
 * or one over 200 characters, is 400 `invalid_query`.
 */
export function searchRoutes(deps: { search: Search }): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.get("/", async (c) => {
    const q = c.req.query("q")?.trim() ?? "";
    if (q.length === 0 || q.length > MAX_QUERY) return c.json({ error: "invalid_query" }, 400);
    const results = await deps.search.search(c.get("user"), q);
    return c.json({ results: results.map(withTimes) });
  });
  return routes;
}

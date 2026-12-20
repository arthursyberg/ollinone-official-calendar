import { Hono } from "hono";
import type { AuthEnv } from "../auth.ts";
import { parseDate, parseNewTask, parseTaskChanges, type Tasks } from "../tasks.ts";
import { jsonBody } from "./events.ts";

const NOT_FOUND = { error: "not_found" } as const;
const INVALID = { error: "invalid_task" } as const;

/** The longest range one task query may cover, in days (matches occurrences). */
const MAX_RANGE_DAYS = 450;

/**
 * `/api/tasks`: the signed-in User's tasks.
 *
 * Task JSON: `{ id, title, notes, dueDate, dueTime, completed, completedAt }`.
 * `dueDate` is `YYYY-MM-DD` or null; `dueTime` is `HH:MM` or null and needs
 * a date (clearing the date clears it). Both float with the User: no time
 * zone. `completedAt` is an instant or null.
 *
 * `GET /` lists every task (undated last); `GET /?from=YYYY-MM-DD&to=YYYY-MM-DD`
 * only those due in that half-open range (at most 450 days). `POST /` takes
 * `{ title?, notes?, dueDate?, dueTime? }`; `PATCH /:id` any of those plus
 * `completed` (true ticks it off, false reopens it). Bad input is 400
 * `invalid_task`; someone else's task is 404.
 */
export function taskRoutes(deps: { tasks: Tasks }): Hono<AuthEnv> {
  const { tasks } = deps;
  const routes = new Hono<AuthEnv>();

  routes.get("/", async (c) => {
    const fromQuery = c.req.query("from");
    const toQuery = c.req.query("to");
    if (fromQuery === undefined && toQuery === undefined) return c.json({ tasks: await tasks.list(c.get("user")) });
    const from = parseDate(fromQuery);
    const to = parseDate(toQuery);
    if (!from || !to || to <= from || days(from, to) > MAX_RANGE_DAYS) return c.json({ error: "invalid_range" }, 400);
    return c.json({ tasks: await tasks.list(c.get("user"), { from, to }) });
  });

  routes.post("/", async (c) => {
    const parsed = parseNewTask(await jsonBody(c));
    if (!parsed.ok) return c.json(INVALID, 400);
    return c.json(await tasks.create(c.get("user"), parsed.value), 201);
  });

  routes.get("/:id", async (c) => {
    const task = await tasks.get(c.get("user"), c.req.param("id"));
    return task ? c.json(task) : c.json(NOT_FOUND, 404);
  });

  routes.patch("/:id", async (c) => {
    const parsed = parseTaskChanges(await jsonBody(c));
    if (!parsed.ok) return c.json(INVALID, 400);
    const updated = await tasks.update(c.get("user"), c.req.param("id"), parsed.value);
    if (updated === "not-found") return c.json(NOT_FOUND, 404);
    if (updated === "invalid") return c.json(INVALID, 400);
    return c.json(updated);
  });

  routes.delete("/:id", async (c) => {
    const removed = await tasks.remove(c.get("user"), c.req.param("id"));
    return removed ? c.body(null, 204) : c.json(NOT_FOUND, 404);
  });

  return routes;
}

function days(from: string, to: string): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
}

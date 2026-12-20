import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isUuid } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import { tasks } from "./db/schema.ts";
import type { User } from "./sessions.ts";

/**
 * A User's tasks: to-dos with an optional due date (`YYYY-MM-DD`) and, with
 * a date, an optional due time (`HH:MM`). Both are wall-clock values that
 * float with the User (no time zone). Tasks are private to their owner; a
 * task of anyone else's is "not found".
 */
export interface Task {
  id: string;
  title: string;
  notes: string;
  dueDate: string | null;
  dueTime: string | null;
  completed: boolean;
  /** When it was ticked off, or null while open. */
  completedAt: Date | null;
}

export interface Tasks {
  create(user: User, input: NewTask): Promise<Task>;
  /** The User's tasks, ordered by due date (undated last), then time; with `due`, only those due in `[from, to)`. */
  list(user: User, due?: { from: string; to: string }): Promise<Task[]>;
  get(user: User, id: string): Promise<Task | null>;
  /** Applies `changes`; "invalid" if the result would have a time without a date. */
  update(user: User, id: string, changes: TaskChanges): Promise<Task | "not-found" | "invalid">;
  remove(user: User, id: string): Promise<boolean>;
}

export interface TaskChanges {
  title?: string;
  notes?: string;
  dueDate?: string | null;
  dueTime?: string | null;
  completed?: boolean;
}

export type NewTask = Required<Omit<TaskChanges, "completed">>;

const MAX = { title: 1000, notes: 20_000 };
const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

type Parsed<T> = { ok: true; value: T } | { ok: false };

/** `YYYY-MM-DD` of a real calendar date, or null. */
export function parseDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d && y >= 1 ? value : null;
}

/** Reads the fields an edit may set from a JSON body; unknown fields are ignored. */
export function parseTaskChanges(body: unknown): Parsed<TaskChanges> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false };
  const b = body as Record<string, unknown>;
  const changes: TaskChanges = {};
  for (const field of ["title", "notes"] as const) {
    if (b[field] === undefined) continue;
    const value = b[field];
    if (typeof value !== "string" || value.length > MAX[field]) return { ok: false };
    changes[field] = value;
  }
  if (b.dueDate !== undefined) {
    if (b.dueDate === null) changes.dueDate = null;
    else {
      const date = parseDate(b.dueDate);
      if (!date) return { ok: false };
      changes.dueDate = date;
    }
  }
  if (b.dueTime !== undefined) {
    if (b.dueTime !== null && (typeof b.dueTime !== "string" || !HH_MM.test(b.dueTime))) return { ok: false };
    changes.dueTime = b.dueTime;
  }
  if (b.completed !== undefined) {
    if (typeof b.completed !== "boolean") return { ok: false };
    changes.completed = b.completed;
  }
  return { ok: true, value: changes };
}

/** Reads a new task from a JSON body: every field is optional; a time needs a date. */
export function parseNewTask(body: unknown): Parsed<NewTask> {
  const parsed = parseTaskChanges(body);
  if (!parsed.ok) return parsed;
  const { completed: _, ...rest } = parsed.value;
  const task = { title: "", notes: "", dueDate: null, dueTime: null, ...rest };
  if (task.dueTime !== null && task.dueDate === null) return { ok: false };
  return { ok: true, value: task };
}

export function createTasks(db: NodePgDatabase, clock: Clock): Tasks {
  const mine = (user: User, id: string) => and(eq(tasks.ownerSub, user.sub), eq(tasks.id, id));

  async function get(user: User, id: string): Promise<Task | null> {
    if (!isUuid(id)) return null;
    const [row] = await db.select().from(tasks).where(mine(user, id));
    return row ? toTask(row) : null;
  }

  return {
    async create(user, input) {
      const [row] = await db
        .insert(tasks)
        .values({
          ownerSub: user.sub,
          title: input.title,
          notes: input.notes,
          dueDate: input.dueDate,
          dueTime: minutes(input.dueTime),
          createdAt: clock.now(),
        })
        .returning();
      return toTask(row!);
    },

    async list(user, due) {
      const where = due
        ? and(eq(tasks.ownerSub, user.sub), gte(tasks.dueDate, due.from), lt(tasks.dueDate, due.to))
        : eq(tasks.ownerSub, user.sub);
      const rows = await db
        .select()
        .from(tasks)
        .where(where)
        .orderBy(sql`${tasks.dueDate} asc nulls last`, sql`${tasks.dueTime} asc nulls first`, asc(tasks.createdAt), asc(tasks.id));
      return rows.map(toTask);
    },

    get,

    async update(user, id, changes) {
      if (!isUuid(id)) return "not-found";
      return db.transaction(async (tx) => {
        const [row] = await tx.select().from(tasks).where(mine(user, id)).for("update");
        if (!row) return "not-found" as const;
        const dueDate = changes.dueDate === undefined ? row.dueDate : changes.dueDate;
        // Clearing the date clears the time with it.
        const dueTime =
          changes.dueTime !== undefined ? minutes(changes.dueTime) : changes.dueDate === null ? null : row.dueTime;
        if (dueTime !== null && dueDate === null) return "invalid" as const;
        const completedAt =
          changes.completed === undefined ? row.completedAt : changes.completed ? (row.completedAt ?? clock.now()) : null;
        const [updated] = await tx
          .update(tasks)
          .set({
            title: changes.title ?? row.title,
            notes: changes.notes ?? row.notes,
            dueDate,
            dueTime,
            completedAt,
          })
          .where(eq(tasks.id, id))
          .returning();
        return toTask(updated!);
      });
    },

    async remove(user, id) {
      if (!isUuid(id)) return false;
      const removed = await db.delete(tasks).where(mine(user, id)).returning({ id: tasks.id });
      return removed.length > 0;
    },
  };
}

function toTask(row: typeof tasks.$inferSelect): Task {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    dueDate: row.dueDate,
    dueTime: row.dueTime === null ? null : hhmm(row.dueTime),
    completed: row.completedAt !== null,
    completedAt: row.completedAt,
  };
}

function minutes(value: string | null): number | null {
  if (value === null) return null;
  const [h, m] = value.split(":").map(Number);
  return h! * 60 + m!;
}

function hhmm(total: number): string {
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

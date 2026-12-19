import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type pg from "pg";

// Same relative path from src/db/ and from the built dist/db/.
const MIGRATIONS_FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
// Any constant works; it only has to be the same for every Calendar process.
const MIGRATION_LOCK_ID = 0x63616c; // "cal"

/**
 * Applies every migration in drizzle/ that this database hasn't had yet.
 *
 * Drizzle records applied migrations in `drizzle.__drizzle_migrations`, so
 * running again is a no-op and an empty database is never taken to mean a
 * first start. An advisory lock lets only one process migrate at a time.
 */
export async function runMigrations(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);
    try {
      await migrate(drizzle({ client }), { migrationsFolder: MIGRATIONS_FOLDER });
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]);
    }
  } finally {
    client.release();
  }
}

/**
 * Runs migrations, retrying with backoff while the database is unreachable,
 * because exiting during install fails the install. Resolves once migrated;
 * stops trying (and never resolves) after `signal` aborts.
 */
export async function migrateWhenReachable(
  pool: pg.Pool,
  options: { signal: AbortSignal; log: (message: string) => void },
): Promise<void> {
  const never = new Promise<void>(() => {});
  let delay = 250;
  for (;;) {
    try {
      await runMigrations(pool);
      return;
    } catch (error) {
      if (options.signal.aborted) return never;
      options.log(`database not ready, retrying migrations in ${delay} ms: ${(error as Error).message}`);
    }
    try {
      await sleep(delay, undefined, { signal: options.signal });
    } catch {
      return never;
    }
    delay = Math.min(delay * 2, 5000);
  }
}

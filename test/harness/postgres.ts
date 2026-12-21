import { randomBytes } from "node:crypto";
import pg from "pg";
import { inject } from "vitest";

/**
 * Creates an empty database on the test Postgres server (started by
 * `test/global-setup.ts`) and returns its URL. Each test gets its own.
 */
export async function createTestDatabase(): Promise<string> {
  const adminUrl = inject("databaseAdminUrl");
  const name = `calendar_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

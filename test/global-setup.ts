import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** A superuser URL for the test Postgres server; tests create their own databases on it. */
    databaseAdminUrl: string;
  }
}

let container: StartedPostgreSqlContainer | undefined;

/**
 * Provides a real PostgreSQL 17 (the Hub's version) for the whole run:
 * `TEST_DATABASE_URL` if set (CI uses a service container), otherwise a
 * throwaway Docker container.
 */
export async function setup(project: TestProject) {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    container = await new PostgreSqlContainer("postgres:17-alpine").start();
    url = container.getConnectionUri();
  }
  project.provide("databaseAdminUrl", url);
}

export async function teardown() {
  await container?.stop();
}

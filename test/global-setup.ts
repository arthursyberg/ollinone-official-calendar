import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { build } from "vite";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    /** A superuser URL for the test Postgres server; tests create their own databases on it. */
    databaseAdminUrl: string;
  }
}

let container: StartedPostgreSqlContainer | undefined;

/**
 * Builds the browser app into web/dist/ (Calendar serves it from there) and
 * provides a real PostgreSQL 17 (the Hub's version) for the whole run:
 * `TEST_DATABASE_URL` if set (CI uses a service container), otherwise a
 * throwaway Docker container.
 */
export async function setup(project: TestProject) {
  const building = build({ configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)), logLevel: "warn" });
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    container = await new PostgreSqlContainer("postgres:17-alpine").start();
    url = container.getConnectionUri();
  }
  await building;
  project.provide("databaseAdminUrl", url);
}

export async function teardown() {
  await container?.stop();
}

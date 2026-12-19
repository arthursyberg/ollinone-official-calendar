import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { manifest } from "../harness/manifest.ts";
import { startStandInHub, type StandInHub } from "../harness/stand-in-hub.ts";

// Checks the built image under the Hub's sandbox (OllinOne
// internal/lifecycle/docker.go). Build it first:
//   docker build --platform linux/amd64 -t ollinone-calendar:test .
const IMAGE = process.env.CALENDAR_IMAGE ?? "ollinone-calendar:test";
const run = promisify(execFile);
const docker = async (...args: string[]) => (await run("docker", args)).stdout.trim();

const id = randomBytes(4).toString("hex");
const network = `calendar-image-test-${id}`;
const postgres = `calendar-image-test-pg-${id}`;
const calendar = `calendar-image-test-app-${id}`;
let hub: StandInHub;
let url: string;

beforeAll(async () => {
  hub = await startStandInHub();
  await docker("network", "create", network);
  await docker(
    "run", "-d", "--name", postgres, "--network", network, "--network-alias", "postgres",
    "-e", "POSTGRES_USER=calendar", "-e", "POSTGRES_PASSWORD=calendar", "-e", "POSTGRES_DB=calendar",
    "postgres:17-alpine",
  );
  await docker(
    "run", "-d", "--name", calendar, "--network", network,
    "--platform", "linux/amd64",
    "--read-only",
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m",
    "--tmpfs", "/run:rw,noexec,nosuid,nodev,size=16m",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--pids-limit", "1024",
    "-p", `127.0.0.1::${manifest.web.port}`,
    "-e", "OLLINONE_APP_URL=https://calendar.hub.test",
    "-e", "OLLINONE_POSTGRES_MAIN_URL=postgres://calendar:calendar@postgres:5432/calendar?sslmode=disable",
    "-e", `OLLINONE_OIDC_CLIENT_ID=${manifest.id}`,
    "-e", "OLLINONE_OIDC_CLIENT_SECRET=test-client-secret",
    "-e", `OLLINONE_OIDC_ISSUER=${hub.issuer}`,
    "-e", "OLLINONE_OIDC_DISCOVERY_URL=http://hub.home.arpa:8082/oidc/.well-known/openid-configuration",
    "-e", `OLLINONE_NOTICE_KEY=${hub.noticeKey}`,
    "-e", `OLLINONE_SECRET_APP_KEY=${"0".repeat(64)}`,
    IMAGE,
  );
  const mapped = await docker("port", calendar, String(manifest.web.port));
  url = `http://${mapped.split("\n")[0]}`;
}, 120_000);

afterAll(async () => {
  await run("docker", ["rm", "-f", "-v", calendar, postgres]).catch(() => {});
  await run("docker", ["network", "rm", network]).catch(() => {});
  await hub?.stop();
});

test("is built for linux/amd64", async () => {
  expect(await docker("image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", IMAGE)).toBe("linux/amd64");
});

test("runs as a non-root user", async () => {
  expect(await docker("exec", calendar, "id", "-u")).not.toBe("0");
});

test("listens on the manifest's port, above 1023", async () => {
  expect(manifest.web.port).toBeGreaterThan(1023);
  expect(await docker("image", "inspect", "--format", "{{json .Config.ExposedPorts}}", IMAGE)).toContain(
    `"${manifest.web.port}/tcp"`,
  );
});

test("passes its health check on a read-only root, with the Hub unreachable", async () => {
  const deadline = Date.now() + 60_000;
  let status = 0;
  while (Date.now() < deadline) {
    status = await fetch(`${url}${manifest.web.healthCheck}`).then((r) => r.status, () => 0);
    if (status === 200) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  expect(status).toBe(200);
}, 70_000);

test("has migrated the database and is still running", async () => {
  const deadline = Date.now() + 60_000;
  let logs = "";
  while (Date.now() < deadline && !logs.includes("database migrated")) {
    logs = (await run("docker", ["logs", calendar])).stdout;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  expect(logs).toContain("database migrated");
  expect(await docker("inspect", "--format", "{{.State.Running}} {{.RestartCount}}", calendar)).toBe("true 0");
}, 70_000);

test("stops cleanly within 10 seconds of SIGTERM", async () => {
  const started = Date.now();
  await docker("stop", "--time", "10", calendar);
  const took = Date.now() - started;

  expect(await docker("inspect", "--format", "{{.State.ExitCode}}", calendar)).toBe("0");
  expect(took).toBeLessThan(10_000);
}, 20_000);

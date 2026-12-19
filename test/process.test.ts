import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { afterEach, expect, test } from "vitest";
import { createTestDatabase } from "./harness/postgres.ts";
import { startStandInHub, type StandInHub } from "./harness/stand-in-hub.ts";

// Runs the real entry point as its own process, the way the container does.

let child: ChildProcess | undefined;
let hub: StandInHub | undefined;

afterEach(async () => {
  if (child && child.exitCode === null) {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
  child = undefined;
  await hub?.stop();
  hub = undefined;
});

async function startProcess(databaseUrl: string) {
  hub = await startStandInHub();
  const port = await freePort();
  child = spawn(process.execPath, ["src/main.ts"], {
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      OLLINONE_APP_URL: "https://calendar.hub.test",
      OLLINONE_POSTGRES_MAIN_URL: databaseUrl,
      OLLINONE_OIDC_CLIENT_ID: "fyi.ollinone.calendar",
      OLLINONE_OIDC_CLIENT_SECRET: "test-client-secret",
      OLLINONE_OIDC_ISSUER: hub.issuer,
      OLLINONE_OIDC_DISCOVERY_URL: hub.discoveryUrl,
      OLLINONE_NOTICE_KEY: hub.noticeKey,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const url = `http://127.0.0.1:${port}`;
  await waitUntilHealthy(url);
  return url;
}

test("stops cleanly within 10 seconds of SIGTERM, even with a connection open", async () => {
  const url = await startProcess(await createTestDatabase());
  // A keep-alive connection that a naive shutdown would wait on.
  await fetch(`${url}/healthz`, { keepalive: true });
  const hanging = net.connect(Number(new URL(url).port), "127.0.0.1");
  hanging.write("GET /healthz HTTP/1.1\r\nHost: x\r\n"); // never finished
  hanging.on("error", () => {});

  const started = Date.now();
  child!.kill("SIGTERM");
  const [code] = await once(child!, "exit");

  expect(code).toBe(0);
  expect(Date.now() - started).toBeLessThan(10_000);
  hanging.destroy();
});

test("keeps running and healthy while the database is unreachable", async () => {
  const url = await startProcess("postgres://calendar:calendar@127.0.0.1:1/calendar?sslmode=disable");

  await new Promise((resolve) => setTimeout(resolve, 1500));

  expect(child!.exitCode).toBeNull();
  expect((await fetch(`${url}/healthz`)).status).toBe(200);
});

async function waitUntilHealthy(url: string) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      if ((await fetch(`${url}/healthz`)).ok) return;
    } catch {}
    if (child?.exitCode !== null) throw new Error(`Calendar exited with ${child?.exitCode}`);
    if (Date.now() > deadline) throw new Error("Calendar never became healthy");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

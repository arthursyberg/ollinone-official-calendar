import { systemClock } from "./clock.ts";
import { loadConfig } from "./config.ts";
import { startServer } from "./server.ts";

// The container's entry point. The Hub gives a container 10 s after SIGTERM
// before killing it, so stopping must finish well inside that.
const FORCE_EXIT_MS = 8000;

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

const server = await startServer(loadConfig(), { clock: systemClock, log });
log(`listening on port ${new URL(server.url).port}`);
server.ready.then(() => log("database migrated"));

let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    log(`${signal} received, stopping`);
    setTimeout(() => process.exit(1), FORCE_EXIT_MS).unref();
    server.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        log(`stop failed: ${(error as Error).message}`);
        process.exit(1);
      },
    );
  });
}

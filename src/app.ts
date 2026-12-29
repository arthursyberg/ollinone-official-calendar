import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type pg from "pg";
import { calendarRoutes } from "./api/calendars.ts";
import { eventRoutes } from "./api/events.ts";
import { freeBusyRoutes } from "./api/free-busy.ts";
import { invitationRoutes } from "./api/invitations.ts";
import { meRoutes } from "./api/me.ts";
import { peopleRoutes } from "./api/people.ts";
import { quickAddRoutes } from "./api/quick-add.ts";
import { searchRoutes } from "./api/search.ts";
import { settingsRoutes } from "./api/settings.ts";
import { taskRoutes } from "./api/tasks.ts";
import { shareRoutes } from "./api/shares.ts";
import { authRoutes, followHub, requireSession, type AuthDeps, type AuthEnv } from "./auth.ts";
import { createCalendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import type { Config } from "./config.ts";
import { createEvents } from "./events.ts";
import { createFreeBusy } from "./free-busy.ts";
import { createHubSignIn } from "./hub-sign-in.ts";
import { createInvitations } from "./invitations.ts";
import { createLive } from "./live.ts";
import { noticeRoutes } from "./notices.ts";
import { createPeople } from "./people.ts";
import { homePage, startingPage } from "./pages.ts";
import { createSearch } from "./search.ts";
import { createSessions } from "./sessions.ts";
import { createSettings } from "./settings.ts";
import { createTasks } from "./tasks.ts";
import { createWebApp } from "./web-app.ts";

export interface AppDeps {
  clock: Clock;
  log: (message: string) => void;
  db: pg.Pool;
  /** Aborts when the server stops (ends live update streams). */
  signal?: AbortSignal;
  /** How often live update streams check their session and send a keep-alive; 25 s unless set. */
  liveHeartbeatMs?: number;
  /** Resolves once the database is migrated. None: requests never wait for it. */
  ready?: Promise<void>;
  /** How long a request that arrives before `ready` waits for it before answering 503; 10 s unless set. */
  startingWaitMs?: number;
}

/** Calendar's HTTP surface. */
export function createApp(config: Config, deps: AppDeps): Hono<AuthEnv> {
  const db = drizzle({ client: deps.db });
  const hub = createHubSignIn(config, deps.clock);
  const calendars = createCalendars(db, deps.clock);
  const sessions = createSessions(db, deps.clock, hub, config.defaultTimeZone);
  const events = createEvents(db, deps.clock, calendars);
  const settings = createSettings(db);
  const tasks = createTasks(db, deps.clock);
  const web = createWebApp();
  const live = createLive({
    pool: deps.db,
    sessions,
    log: deps.log,
    heartbeatMs: deps.liveHeartbeatMs ?? 25_000,
    signal: deps.signal,
  });
  const app = new Hono<AuthEnv>();

  // Answers as soon as the server listens: never touches the Hub or the
  // database, and says nothing about versions or errors.
  app.get("/healthz", (c) => c.text("ok"));

  // Must match `notices.endpoint` in apps/calendar/ollinone.yaml.
  app.route(
    "/ollinone/notices",
    noticeRoutes({
      noticeKey: config.noticeKey,
      clientId: config.oidc.clientId,
      log: deps.log,
      handlers: {
        // User Deletion. Erasing an unknown or already-erased User succeeds.
        "user.deleted": (notice) => sessions.eraseUser(notice.subject),
      },
    }),
  );

  // Everything from here on needs the migrated database (Notices are
  // verified without it; the Hub retries a failed one). The Hub reports
  // Calendar healthy as soon as it listens, so a browser can arrive while
  // the migrations still run: it waits for them a while, then gets a 503 to
  // retry, never a 500 from a missing table.
  if (deps.ready) {
    let migrated = false;
    void deps.ready.then(() => (migrated = true));
    const startingWaitMs = deps.startingWaitMs ?? 10_000;
    app.use(async (c, next) => {
      if (!migrated) {
        let timer: NodeJS.Timeout | undefined;
        const waited = await Promise.race([
          deps.ready!.then(() => true),
          new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), startingWaitMs))),
        ]);
        clearTimeout(timer);
        if (!waited) {
          c.header("retry-after", "5");
          return c.req.path.startsWith("/api/") ? c.json({ error: "starting" }, 503) : c.html(startingPage(), 503);
        }
      }
      await next();
    });
  }

  const auth: AuthDeps = {
    config,
    clock: deps.clock,
    db,
    hub,
    sessions,
    log: deps.log,
    onSignIn: (user) => calendars.ensureDefault(user),
  };
  app.route("/", authRoutes(auth));

  // The browser app's built files hold no data, so they need no session.
  app.get("/assets/*", (c) => web.asset(c));
  // Nor do the PWA's service worker, manifest and icons (browsers fetch
  // the manifest without cookies).
  for (const path of ["/sw.js", "/manifest.webmanifest", "/icons/*"]) app.get(path, (c) => web.pwaFile(c));

  // Everything below needs a session.
  app.use("*", requireSession(auth));

  // The browser app. Its state (the date, later the view) lives in the
  // query string, so `/` is its only page.
  app.get("/", followHub(auth), async (c) => {
    const { sub, username, timeZone } = c.get("user");
    const shell = await web.shell({ user: { sub, username, timeZone } });
    c.header("cache-control", "no-store");
    if (shell === null) deps.log("web/dist is missing (run npm run build); serving the plain home page");
    return c.html(shell ?? homePage(username));
  });
  app.route("/api/me", meRoutes({ db, clock: deps.clock, calendars, events, tasks, settings }));
  app.route("/api/calendars", calendarRoutes({ calendars }));
  app.route("/api/calendars", shareRoutes({ calendars }));
  const people = createPeople(db);
  app.route("/api/people", peopleRoutes({ people }));
  app.route("/api/quick-add", quickAddRoutes({ clock: deps.clock, people }));
  app.route("/api", eventRoutes({ events }));
  app.route("/api", invitationRoutes({ invitations: createInvitations(db, deps.clock, calendars, events) }));
  app.route("/api/search", searchRoutes({ search: createSearch(db, deps.clock, calendars) }));
  app.route("/api/settings", settingsRoutes({ settings }));
  app.route("/api/free-busy", freeBusyRoutes({ freeBusy: createFreeBusy(db, deps.clock, settings) }));
  app.route("/api/tasks", taskRoutes({ tasks }));
  // Live updates (Server-Sent Events); see src/live.ts.
  app.get("/api/updates", (c) => live.stream(c, c.get("user"), c.get("session")));

  return app;
}

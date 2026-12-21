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
import { authRoutes, requireSession, type AuthDeps, type AuthEnv } from "./auth.ts";
import { createCalendars } from "./calendars.ts";
import type { Clock } from "./clock.ts";
import type { Config } from "./config.ts";
import { createDevices } from "./devices.ts";
import { createEvents } from "./events.ts";
import { createPush } from "./push.ts";
import { deviceRoutes } from "./api/devices.ts";
import { notificationPreferenceRoutes } from "./api/notification-preferences.ts";
import { reminderRoutes } from "./api/reminders.ts";
import { startNotificationWorker } from "./notifications.ts";
import { createReminders } from "./reminders.ts";
import { createFreeBusy } from "./free-busy.ts";
import { createHubSignIn } from "./hub-sign-in.ts";
import { createInvitations } from "./invitations.ts";
import { createInvitationNotifier } from "./invitation-notifications.ts";
import { createLive } from "./live.ts";
import { createMail } from "./mail.ts";
import { createOutsideGuests } from "./outside-guests.ts";
import { rsvpRoutes } from "./rsvp.ts";
import { bookRoutes } from "./book.ts";
import { bookingPageRoutes } from "./api/booking-pages.ts";
import { createBookingPages } from "./booking-pages.ts";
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
  /** Resolves once the database is migrated: the notification worker starts then. None: it never starts. */
  ready?: Promise<void>;
  /** How often the notification worker looks for due reminders and work; 10 s unless set. */
  workerIntervalMs?: number;
  /** How Web Push requests reach the browsers' push services; `fetch` unless set (tests). */
  pushFetch?: typeof fetch;
  /** How long a request that arrives before `ready` waits for it before answering 503; 10 s unless set. */
  startingWaitMs?: number;
}

/** Calendar's HTTP surface. */
export function createApp(config: Config, deps: AppDeps): Hono<AuthEnv> {
  const db = drizzle({ client: deps.db });
  const hub = createHubSignIn(config, deps.clock);
  const calendars = createCalendars(db, deps.clock);
  const notifier = createInvitationNotifier(config.appUrl, deps.clock);
  // Email to guests outside the Hub: a small outbox of its own beside the
  // notification worker (same interval), started once migrated.
  const mail = createMail(db, deps.clock, config.smtp, { log: deps.log, pollMs: deps.workerIntervalMs ?? 10_000 });
  void deps.ready?.then(() => mail.start(deps.signal));
  const outside = createOutsideGuests(db, deps.clock, mail, config.appUrl);
  // Erasing a User deletes their unshared calendars' events: their outside guests are told.
  const sessions = createSessions(db, deps.clock, hub, config.defaultTimeZone, (tx, sub) => outside.ownerErasing(tx, sub));
  const bookingPages = createBookingPages(db, { clock: deps.clock, calendars, mail, appUrl: config.appUrl });
  const events = createEvents(db, deps.clock, calendars, outside, notifier, bookingPages);
  const settings = createSettings(db);
  const tasks = createTasks(db, deps.clock);
  const push = createPush({ appKey: config.appKey, contact: config.appUrl || "https://calendar.invalid", clock: deps.clock, fetch: deps.pushFetch, log: deps.log });
  const devices = createDevices(db, deps.clock);
  const reminders = createReminders(db, calendars, events);
  if (deps.ready) {
    startNotificationWorker({
      db,
      clock: deps.clock,
      push,
      hub,
      appUrl: config.appUrl,
      log: deps.log,
      intervalMs: deps.workerIntervalMs ?? 10_000,
      ready: deps.ready,
      signal: deps.signal,
    });
  }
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

  // Guests outside the Hub answer through their token link, with no
  // session (src/rsvp.ts; rate limited per IP and per token).
  app.route("/rsvp", rsvpRoutes({ outside, clock: deps.clock }));

  // Booking pages: anyone with the link books a free slot, with no
  // session (src/book.ts; rate limited per IP and per link).
  app.route("/", bookRoutes({ bookingPages, clock: deps.clock, mail: mail.enabled }));

  // Everything below needs a session.
  app.use("*", requireSession(auth));

  // The browser app. Its state (the date, later the view) lives in the
  // query string, so `/` is its only page.
  app.get("/", async (c) => {
    const { sub, username, timeZone } = c.get("user");
    const shell = await web.shell({ user: { sub, username, timeZone }, mail: mail.enabled });
    c.header("cache-control", "no-store");
    if (shell === null) deps.log("web/dist is missing (run npm run build); serving the plain home page");
    return c.html(shell ?? homePage(username));
  });
  app.route("/api/me", meRoutes({ db }));
  app.route("/api/calendars", calendarRoutes({ calendars }));
  app.route("/api/calendars", shareRoutes({ calendars }));
  const people = createPeople(db);
  app.route("/api/people", peopleRoutes({ people }));
  app.route("/api/quick-add", quickAddRoutes({ clock: deps.clock, people }));
  app.route("/api", eventRoutes({ events }));
  app.route("/api", invitationRoutes({ invitations: createInvitations(db, deps.clock, calendars, events, outside, notifier) }));
  app.route("/api/search", searchRoutes({ search: createSearch(db, deps.clock, calendars) }));
  app.route("/api/settings", settingsRoutes({ settings }));
  app.route("/api/free-busy", freeBusyRoutes({ freeBusy: createFreeBusy(db, deps.clock, settings) }));
  app.route("/api/tasks", taskRoutes({ tasks }));
  app.route("/api/devices", deviceRoutes({ devices, publicKey: push.publicKey }));
  app.route("/api/notification-preferences", notificationPreferenceRoutes({ db }));
  app.route("/api", reminderRoutes({ reminders }));
  app.route("/api", bookingPageRoutes({ bookingPages }));
  // Live updates (Server-Sent Events); see src/live.ts.
  app.get("/api/updates", (c) => live.stream(c, c.get("user"), c.get("session")));

  return app;
}

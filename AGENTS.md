# Calendar (OllinOne App)

TypeScript App for OllinOne Hubs: Node 24, Hono, Drizzle on PostgreSQL. The contract it must keep is OllinOne's `docs/app-package.md`.

## Commands

| What | Command | Needs |
|---|---|---|
| Install | `npm ci` | Node 24+ |
| Typecheck | `npm run typecheck` | |
| Seam 1 tests | `npm test` (also builds the browser app into `web/dist/`) | Docker running (starts `postgres:17-alpine` via Testcontainers), or `TEST_DATABASE_URL` set to a superuser URL; for UI tests Playwright's Chromium (`npx playwright install chromium`) or Google Chrome installed |
| One test file | `npx vitest run test/notices.test.ts` | as above |
| Build | `npm run build` (server into `dist/`, browser app into `web/dist/`; `npm run build:web` for just the latter) | |
| Run locally | `npm run build:web && npm run dev` (runs `src/main.ts` directly) | the `OLLINONE_*` env vars, see `src/config.ts` |
| New migration | edit `src/db/schema.ts`, then `npm run db:generate` | |
| Package check | `npm run check:package` (add `-- -previous DIR` to check an update) | Go 1.24+ |
| Image tests | `docker build --platform linux/amd64 -t ollinone-calendar:test . && npm run test:image` | Docker |
| Seam 2 (real Hub) | `npm run test:seam2` (add `-- -run TestName` for one; ~30 s a test) | Docker with Compose v2, Go 1.24+, Node.js; clones OllinOne into `~/.cache` (`OLLINONE_DIR` to choose) |

CI (`.github/workflows/ci.yml`) runs all of the above.

## Layout

A map: each module's own header comment has the detail (API shapes sit at the top of each `src/api/*.ts`). Read it before changing the module.

Server core:

- `src/main.ts`: entry point; SIGTERM must exit within 10 s. `src/server.ts`: listens first, then migrates in the background (`ready`); never exits because the Hub or the database is down (the Hub fails an install whose container exits). The Hub calls Calendar healthy before the migrations finish, so until then every route but `/healthz` and Notices waits for `ready` (up to `startingWaitMs`, 10 s), then answers 503 with `Retry-After` (`{"error":"starting"}` under `/api/`).
- `src/app.ts`: wires modules and mounts routers. Routes after `requireSession` read the User with `c.get("user")`. Public routes (`/rsvp`, `/book`, `/booking`, `/assets`, PWA files) are mounted before it.
- `src/api/`: one JSON router per resource, mounted under `/api/` (401 `{"error":"sign_in_required"}` without a session). `src/api/http.ts` holds what they share: `jsonBody` (mutating requests must send `application/json`, which keeps cross-site forms out), `isObject`, and `NOT_FOUND`/`FORBIDDEN` refusals (`if (isRefusal(x)) return refuse(c, x)`). Errors are `{"error":"snake_case_code"}`; something the User can't see is 404, visible-but-not-allowed is 403 `forbidden`.
- `src/config.ts` (the only place that reads env), `src/clock.ts` (domain code reads time through `Clock`), `src/time.ts` (zones, `instantAt`, `wallTime`), `src/db/` + `drizzle/` (schema and SQL migrations).
- `src/hub-sign-in.ts` (OIDC client), `src/auth.ts` (`/auth/*`, `requireSession`; `onSignIn` runs `ensureDefault`; the callback saves the browser's locale), `src/sessions.ts` (sessions tied to Hub tokens; sign-out ends every session of the User, and works with the Hub unreachable; `eraseUser` for User Deletion), `src/notices.ts` (verified Notices), `src/pages.ts` (server-rendered sign-in/out pages).

Calendars and events:

- `src/calendars.ts`: calendars, sharing, preferences, and access: `access(user, calendarId)` → `Role` (`owner|editor|viewer|freebusy`, or null → 404), `canManage`, `eventAccess(role, visibility)` → `edit|read|busy`. With `levelOf` (`src/guests.ts`, adds `guest`) the one place that decides who may do what.
- `src/events.ts`: event CRUD, input parsing, `occurrences(range)`. `src/occurrences.ts`: `expandOccurrences`, the pure expansion (all-day dates, repeating series, exceptions). `src/recurrence.ts`: RRULE parsing and `seriesStarts` (wall-clock, DST-safe). `src/series.ts`: pure scope edits ("this", "following" split, "all").
- `src/guests.ts`, `src/invitations.ts`: Hub guests, answers, proposals, guest permissions. `src/outside-guests.ts` + `src/rsvp.ts`: guests by email (only with `SMTP_*`; `config.smtp`), answering at `/rsvp/<token>`. `src/mail.ts`: `mail_outbox` and its worker.
- `src/booking-pages.ts` + `src/book.ts`: booking pages and their public pages. The booker may cancel until the booking starts, not after; `?tz=` shows the public pages in another zone (both deliberate, keep them).
- `src/away.ts`: out of office and focus time (`kind`). Out of office declines the owner's waiting invitations that it covers, when it's made, when it moves, and when they're invited.
- `src/reminders.ts`, `src/notifications.ts` (the worker: reminder sweep, `notification_jobs` delivery, session renewal), `src/push.ts` (RFC 8291/8292), `src/devices.ts`, `src/invitation-notifications.ts`, `src/notification-preferences.ts`.
- `src/live.ts`: `GET /api/updates`, the SSE stream fed only by Postgres LISTEN/NOTIFY triggers (`drizzle/0008_live_updates.sql` and later), so every write counts without code in routes.
- `src/search.ts`, `src/free-busy.ts` (Find a time), `src/quick-add.ts` (pure English parser, saves nothing), `src/settings.ts` (per-User view settings; add new ones here), `src/tasks.ts`, `src/people.ts`.

Server-written text (`src/i18n.ts`): pushes, emails and server pages take every string from `src/messages/en.ts` through `t(key, params)`; add a key, never inline text. Dates and times go through `formats(locale)`: a User's locale is their sign-in browser's `Accept-Language` (`users.locale`), a booker's or outside guest's is the request's (bookings keep it, `bookings.locale`, for later email); unknown keeps Calendar's English formats. `t()` output is escaped by `html`, so tests reading raw HTML see `&#39;` for apostrophes: read through the test's `text()`.

Browser app (`web/`, React SPA built by Vite, own `web/tsconfig.json`):

- `src/web-app.ts` serves it: the shell at `/` with `<script id="boot">`, `/assets/*`, PWA files (`PWA_FILES`). State lives in the query string (`?view=&date=`).
- `web/src/App.tsx` (layout and actions), `data.ts` (`useCalendars`, `useOccurrences`, `useTasks`, `useBookings`), `shortcuts.ts` (`useShortcuts`; the keys live in `App.tsx`'s `VIEW_KEYS`/`shortcut` and are listed by `ShortcutsDialog.tsx`: change both together), `useAction.ts` (`{busy, message, run}` for a dialog's async button), `api.ts` (client; a 401 reloads into sign-in), `live.ts` (`useLiveUpdates`), `undo.ts` + `StatusBar.tsx`, `eventDrag.ts`, `views.ts`, `dates.ts` (everything in the User's zone: use its helpers, never `toLocale*`/`getDate`).
- Views: `WeekView.tsx` (day/week/custom), `MonthView.tsx`, `YearView.tsx`, `AgendaView.tsx`. Each view root has `data-view`, each day `data-date`; editable events carry `data-occurrence-key` (`occurrenceKey`).
- Dialogs: `EventDialog.tsx`, `EventDetails.tsx`, `ScopeDialog.tsx`, `GuestsSection.tsx`, `FindTimeDialog.tsx`, `CalendarDialog.tsx`, `SharingSection.tsx`, `BookingPageDialog.tsx`, `TaskDialog.tsx`, `SettingsDialog.tsx`, `Reminders.tsx`, `Notifications.tsx`.
- Text: every string through `t(key, params)` (`web/src/i18n.ts`) from `web/src/messages/en.ts`. `test/polish-ui.test.ts` finds strings that skip it (pseudo-locale ⟦ ⟧) and runs axe-core: add new data titles to its `DATA` list and new dialogs to its `everywhere` walk.
- `web/public/sw.js`: the service worker (offline copy of the shell and API GETs; wiped around `/auth/`); bump its `VERSION` when cached shapes change. `phone.css` (≤ 640 px, `PHONE` in `App.tsx`), `theme.ts`.

Package, release and tests:

- `apps/calendar/`: the App Package; `image: "{{IMAGE}}"` is filled in at release.
- `test/`: seam 1 tests. `test/harness/`: `startCalendar`, `startStandInHub` (`discoveryDown` makes the Hub unreachable), `calendar.browser()` (`Browser`; `language` sets `Accept-Language`), `openPage`/`launchChromium` (`real-browser.ts`, default locale en-GB), `startPushService`, `startRecordingSmtpServer`, `createTestDatabase`, `TestClock`, `startDatabaseProxy`, and `people.ts`: `signedIn`, `signedInWithDevice`, `api`/`ok`, `createEvent`, `pushesTo`, `quiet()` (waits `QUIET_MS` before asserting nothing happened). Reach for these before writing a local helper.
- `test/image/`: the built image under the Hub's sandbox flags. `test/seam2/`: contract checks on a real Hub (Go, OllinOne's harness through the go.work `scripts/seam2.sh` generates; `go vet -tags integration ./...` with `GOWORK=off` works from the module cache). The test image is built with `CALENDAR_TEST_ACCESS_TOKEN_SECONDS=3`; on Docker Desktop the push to the throwaway registry fails and the local image's digest is used (needs the containerd image store). Bump the OllinOne commit in `scripts/seam2.sh`, `scripts/check-package.sh` and `test/seam2/go.mod` together.

## Cross-cutting rules

- Every calendar or event route decides access through `access`/`eventAccess`/`levelOf`; anything that returns occurrences or events to someone other than the owner goes through `eventAccess` (busy blocks: `busyOnly: true`, blank details).
- Any new way of changing or deleting an event must, inside its write transaction: call `OutsideGuests.changed/split/deleting`, queue `InvitationNotifier` notices when something guests notice changed, run `declineForAbsences` for out of office, and pass `{ occurrence, scope }` for a repeating event from the browser. Deleting events cancels their bookings (a `BEFORE DELETE` trigger) and `Events.remove` emails the booker.
- Anything added to events must decide what a "following" split and a duplicate copy (`src/series.ts` header). New event columns count as busy-block changes in live updates unless added to the trigger's detail columns (`src/live.ts` header).
- Anything a User owns cascades from `users`; anything others keep that credits them is `ON DELETE SET NULL` and shows as "deleted user". User erasure passes shared calendars on and emails outside guests of the User's events.
- New pushes queue `notification_jobs` with a unique `key` and `{type, title, body, url, tag}`; add a new `type` to `KIND_OF` in `src/notification-preferences.ts`.
- Public pages (no session): no JS, strict CSP (axe needs Playwright's `bypassCSP`), `no-store`, `no-referrer`, `noindex`, rate limited with `createRateLimiter`; GETs change nothing; unknown and turned-off links are the same 404.

## Releasing

Publishing a GitHub release (tag `vX.Y.Z`) runs `.github/workflows/release.yml`: builds the linux/amd64 image, pushes it to `ghcr.io/<owner>/ollinone-calendar`, renders `apps/calendar/` with the pinned digest, checks it with `scripts/check-package.sh -previous <last release's package>`, and attaches `ollinone-package.tar.gz` to the release.

- One manual step, after the first release: on GitHub, open the `ollinone-calendar` package (profile or organization → Packages → Package settings) and set its visibility to Public, so Hubs can pull it without credentials.
- The release image is built with no build args. `CALENDAR_TEST_ACCESS_TOKEN_SECONDS` (`testAccessTokenSeconds` in `src/config.ts`) exists only so seam 2's test image renews tokens within a test; it must stay empty in every release image.

## Rules for tests

- Test only through HTTP, as a browser, the Hub, a guest or a booker would. Don't assert on tables or internal modules.
- Every test gets its own database from `createTestDatabase()`.
- UI flows (drag, dialogs, layout) run in a real browser (`test/week-view.test.ts` shows the pattern): set up data through the API, drive the page by role and label, check results through the API or the page. Pin the browser's `timezoneId` and open dates with `?date=`, since the browser's clock is real time; where "now" matters (now line, Today), fix it with `page.clock.setFixedTime(...)` before opening the page (`test/views.test.ts`). The views show the User's zone (new test Users are in `UTC`), so set it with `PATCH /api/me` to match the browser's.
- Reminders come due on Calendar's clock (`calendar.clock.set(...)`); wait for each with `expect.poll` before moving the clock again, since a sweep looks back at most 15 minutes. Headless Chromium has no push service: stub `PushManager.prototype.subscribe` with a `calendar.push.subscribe()` subscription (`test/reminders-ui.test.ts`).
- Offline tests (`test/offline.test.ts`) abort every routed request. A navigation the service worker answers gives Playwright no `waitForResponse` event, and `/auth/` requests may show only as the worker's: wait for the URL, or watch the context (`context.waitForEvent("request")`). Routed responses can't stream, so `openPage` replaces the page's `EventSource` with a stand-in while the harness holds the real stream.
- Make real-browser tests deterministic: wait on the API or the page with `expect.poll`/`waitFor`, never fixed sleeps; for drags, compute points from a day column's box after scrolling the event into view and move in steps (`test/direct-editing-ui.test.ts`). `getByLabel` matches substrings, so `"End"` also finds the dialog's "Calendar": pass `{ exact: true }`.
- Extend the stand-in Hub rather than mocking Calendar's internals. It must keep behaving like the real Hub (see OllinOne `internal/oidcprovider/`); seam 2 (real Hub) tests catch drift.

## Writing code

- Imports use `.ts` extensions; only erasable TypeScript syntax (no enums, namespaces or parameter properties), so `node src/main.ts` works.
- Build every absolute URL from `config.appUrl`. Read env only in `src/config.ts`.
- `/healthz` must never touch the Hub or the database and must reveal nothing.
- Raise `dataVersion` in `apps/calendar/ollinone.yaml` whenever a migration changes the data's shape compared with the last release (CI checks against it). Nothing is released yet, so it stays 1 until the first release. Migrations must be safe on data from any earlier version.

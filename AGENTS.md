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

- `src/main.ts`: entry point; handles SIGTERM (must exit within 10 s).
- `src/server.ts`: listens first, then migrates in the background (`ready`). Never exits because the Hub or the database is down: the Hub fails an install whose container exits.
- `src/app.ts`: the HTTP surface (Hono): wires modules and mounts routers. Routes registered after `requireSession` need a session; read the User with `c.get("user")`. The JSON API lives under `/api/` (401 `{"error":"sign_in_required"}` without a session); put each resource's routes in its own file in `src/api/` and mount it here. Errors are `{"error":"snake_case_code"}`; something the User can't see is 404, never 403. Mutating requests must send `application/json` (read bodies with `jsonBody`), which keeps cross-site forms out.
- `src/calendars.ts`: calendars, sharing and access. `access(user, calendarId)` gives the User's `Role` (`owner|editor|viewer|freebusy`, or null: answer 404), and `canManage(role)` / `eventAccess(role, visibility)` (`edit|read|busy`) say what it allows: together the one place that decides who may do what; every calendar or event route goes through them. Visible-but-not-allowed is 403 `{"error":"forbidden"}`. Shares live in `calendar_shares` (owner never listed); a recipient's color is their `calendar_preferences.color`; unsharing or leaving deletes the recipient's preferences row. `list` returns own and shared calendars, each with `owner: {sub, username}`. `ensureDefault` runs at every sign-in (`onSignIn` in `src/auth.ts`) and gives a User without a default calendar a new one; at most one default per owner (partial unique index): moving it (`PATCH {isDefault: true}`) and deleting take a per-owner advisory lock (`lockOwner`), and the default can't be deleted (409 `default_calendar`) until another is made the default. A User's order and hidden flag for each calendar live in `calendar_preferences` (per User, so sharing can give each member their own; no row means not hidden, after the positioned ones); creating or reordering writes every position.
- `src/events.ts`: event create/read/edit/delete and `occurrences(range)`. Input parsing (`parseNewEvent`, `parseEventChanges`) lives here. Times are RFC 3339 instants with an explicit offset; each event keeps its IANA `timeZone` (`src/time.ts` validates zones).
- `src/people.ts`: the Users Calendar knows (they opened it once); `search` is the autocomplete for sharing and, later, inviting.
- `src/occurrences.ts`: `expandOccurrences(events, range)`, the pure function that turns stored events into occurrences for a range. Recurrence extends it; callers stay as they are.
- `src/api/`: JSON routers. `GET|POST /api/calendars`, `PATCH|DELETE /api/calendars/:id`, `PUT /api/calendars/order` (shapes at the top of `src/api/calendars.ts`); `GET|POST /api/calendars/:id/shares`, `PUT|DELETE /api/calendars/:id/shares/:sub` (a recipient deleting their own share leaves; `src/api/shares.ts`); `GET /api/people?q=` (`src/api/people.ts`); `GET /api/occurrences?start=&end=&timeZone=` (half-open range, at most 450 days); `POST /api/events` (no `calendarId` means the default calendar), `GET|PATCH|DELETE /api/events/:id`. Shapes are documented at the top of `src/api/events.ts`. Events a User may only see as busy come out of `occurrences` as busy blocks (`busyOnly: true`, blank `eventId`/`title`/`location`; free ones left out); anything new that returns occurrences or events to someone other than the owner must go through `eventAccess` too.
- `src/settings.ts` + `src/api/settings.ts`: the User's view settings (`GET|PATCH /api/settings`: week start, weekends, working hours and days, second time zone, custom view length), one `view_settings` row per User (none means the defaults; erased with the User by cascade). Days count as `Date#getDay` does: 0 is Sunday. Add later per-User settings here (the User's own time zone belongs here too).
- `src/web-app.ts`: serves the browser app: `/assets/*` without a session, and the shell at `/` with `<script id="boot">` (the User) injected. The app's state lives in the query string (`?view=day|week|month|year|agenda|custom&date=YYYY-MM-DD`, default week of today), so `/` is its only page.
- `web/`: the browser app, a React SPA built by Vite (`vite.config.ts` at the root, own `web/tsconfig.json`, typechecked by `npm run typecheck`). `web/src/api.ts` is the API client (a 401 reloads into sign-in); `views.ts` (pure: each view's days and fetch range, next/previous, titles); `WeekView.tsx` (the time grid for day, week and custom views: drag to create, working-hours shading, now line, second-zone gutter), `MonthView.tsx`, `YearView.tsx`, `AgendaView.tsx` (next 30 days), `MonthTable.tsx` (small month table used by `MiniMonth.tsx` in the sidebar and the year view), `SettingsDialog.tsx`, `layout.ts` (overlapping events side by side), `EventDialog.tsx`, `CalendarList.tsx` (the sidebar: show/hide, move up/down, settings), `CalendarDialog.tsx` (new calendar and settings of an owned one, with a confirmation before deleting, and `SharingSection.tsx`: shares with autocomplete), `SharedCalendarDialog.tsx` (a recipient's settings: own color, leave), `EventDetails.tsx` (read-only event for viewers); `api.occurrences` gives busy blocks a unique `eventId` (`busy-N`) and the title "Busy", and `App.open` ignores them; hidden calendars' occurrences are fetched and filtered out in `App.tsx`, `dates.ts` (for now everything shows in the browser's time zone). Weekends (Saturday, Sunday) hide from week, custom and month views; the year view and mini calendar always show whole weeks. Every view root carries `data-view`, and day columns/cells carry `data-date`. React and Vite are dev dependencies: the image ships only the built files.
- `src/hub-sign-in.ts`: the OIDC client for the Hub (oauth4webapi); lazy discovery, PKCE, renewal, end-session URL.
- `src/sessions.ts`: server-side sessions tied to Hub tokens; `currentUser` renews under a row lock; `eraseUser` for User Deletion.
- `src/auth.ts`: `/auth/sign-in`, `/auth/callback`, `/auth/sign-out` and the `requireSession` middleware. `src/pages.ts`: server-rendered pages (signed-out page and friends).
- `src/notices.ts`: the verified Notice endpoint. Register per-type handlers via `handlers`.
- `src/db/`: Drizzle schema and migration runner; SQL migrations live in `drizzle/`.
- `src/clock.ts`: read time through `Clock`, never `new Date()` in domain code, so tests can control it.
- `apps/calendar/`: the App Package. `image: "{{IMAGE}}"` is a template filled in at release.
- `test/`: seam 1 tests (Calendar's HTTP surface). `test/image/`: checks the built image under the Hub's sandbox flags.
- `test/seam2/`: seam 2 contract checks, a small Go module using OllinOne's integration harness (`test/integration/harness`) through a go.work that `scripts/seam2.sh` generates. Each test installs `apps/calendar` from a Community Source on a fresh real Hub. The test image is built with `CALENDAR_TEST_ACCESS_TOKEN_SECONDS=3` (Dockerfile build arg, `testAccessTokenSeconds` in `src/config.ts`) so renewal happens within a test; release images leave it empty. On Docker Desktop the push to the throwaway registry fails and the local image's digest is used (needs the containerd image store). Bump the OllinOne commit in `scripts/seam2.sh`, `scripts/check-package.sh` and `test/seam2/go.mod` together.
- `test/harness/`: `launchChromium` and `openPage` (`real-browser.ts`: a Playwright page carrying a harness browser's session, reaching Calendar at `config.appUrl`), `startCalendar` (in-process Calendar on a free port), `startStandInHub` (OIDC Provider whose discovery URL is on a different origin from the issuer, with Users, Restriction, deletion (and `restoreUser`, to check an erased User left nothing), refresh failures and recorded requests; Notice signer with a test Ed25519 key; its `clock` is shared with Calendar), `calendar.browser()` (a cookie-keeping `Browser` that reaches Calendar at `config.appUrl`; `browser.json(method, url, body)` calls the API), `signIn` (open a page and sign in at the Hub), `createTestDatabase` (fresh real Postgres database per test), `TestClock`, `startDatabaseProxy` (a database that is unreachable until told otherwise), `manifest` (the parsed package, so tests use its paths).

## Rules for tests

- Test only through HTTP, as a browser, the Hub, a guest or a booker would. Don't assert on tables or internal modules.
- Every test gets its own database from `createTestDatabase()`.
- UI flows (drag, dialogs, layout) run in a real browser (`test/week-view.test.ts` shows the pattern): set up data through the API, drive the page by role and label, check results through the API or the page. Pin the browser's `timezoneId` and open dates with `?date=`, since the browser's clock is real time; where "now" matters (now line, Today), fix it with `page.clock.setFixedTime(...)` before opening the page (`test/views.test.ts`).
- Extend the stand-in Hub rather than mocking Calendar's internals. It must keep behaving like the real Hub (see OllinOne `internal/oidcprovider/`); seam 2 (real Hub) tests catch drift.

## Writing code

- Imports use `.ts` extensions; only erasable TypeScript syntax (no enums, namespaces or parameter properties), so `node src/main.ts` works.
- Build every absolute URL from `config.appUrl`. Read env only in `src/config.ts`.
- `/healthz` must never touch the Hub or the database and must reveal nothing.
- Raise `dataVersion` in `apps/calendar/ollinone.yaml` whenever a migration changes the data's shape compared with the last release (CI checks against it). Nothing is released yet, so it stays 1 until the first release. Migrations must be safe on data from any earlier version.

# Calendar (OllinOne App)

TypeScript App for OllinOne Hubs: Node 24, Hono, Drizzle on PostgreSQL. The contract it must keep is OllinOne's `docs/app-package.md`.

## Commands

| What | Command | Needs |
|---|---|---|
| Install | `npm ci` | Node 24+ |
| Typecheck | `npm run typecheck` | |
| Seam 1 tests | `npm test` | Docker running (starts `postgres:17-alpine` via Testcontainers), or `TEST_DATABASE_URL` set to a superuser URL |
| One test file | `npx vitest run test/notices.test.ts` | as above |
| Build server | `npm run build` (writes `dist/`) | |
| Run locally | `npm run dev` (runs `src/main.ts` directly) | the `OLLINONE_*` env vars, see `src/config.ts` |
| New migration | edit `src/db/schema.ts`, then `npm run db:generate` | |
| Package check | `npm run check:package` (add `-- -previous DIR` to check an update) | Go 1.24+ |
| Image tests | `docker build --platform linux/amd64 -t ollinone-calendar:test . && npm run test:image` | Docker |
| Seam 2 (real Hub) | `npm run test:seam2` (add `-- -run TestName` for one; ~30 s a test) | Docker with Compose v2, Go 1.24+, Node.js; clones OllinOne into `~/.cache` (`OLLINONE_DIR` to choose) |

CI (`.github/workflows/ci.yml`) runs all of the above.

## Layout

- `src/main.ts`: entry point; handles SIGTERM (must exit within 10 s).
- `src/server.ts`: listens first, then migrates in the background (`ready`). Never exits because the Hub or the database is down: the Hub fails an install whose container exits.
- `src/app.ts`: the HTTP surface (Hono). Add routes here. Routes registered after `requireSession` need a session; read the User with `c.get("user")`. The JSON API lives under `/api/` (401 `{"error":"sign_in_required"}` without a session).
- `src/hub-sign-in.ts`: the OIDC client for the Hub (oauth4webapi); lazy discovery, PKCE, renewal, end-session URL.
- `src/sessions.ts`: server-side sessions tied to Hub tokens; `currentUser` renews under a row lock; `eraseUser` for User Deletion.
- `src/auth.ts`: `/auth/sign-in`, `/auth/callback`, `/auth/sign-out` and the `requireSession` middleware. `src/pages.ts`: server-rendered pages (signed-out page and friends).
- `src/notices.ts`: the verified Notice endpoint. Register per-type handlers via `handlers`.
- `src/db/`: Drizzle schema and migration runner; SQL migrations live in `drizzle/`.
- `src/clock.ts`: read time through `Clock`, never `new Date()` in domain code, so tests can control it.
- `apps/calendar/`: the App Package. `image: "{{IMAGE}}"` is a template filled in at release.
- `test/`: seam 1 tests (Calendar's HTTP surface). `test/image/`: checks the built image under the Hub's sandbox flags.
- `test/seam2/`: seam 2 contract checks, a small Go module using OllinOne's integration harness (`test/integration/harness`) through a go.work that `scripts/seam2.sh` generates. Each test installs `apps/calendar` from a Community Source on a fresh real Hub. The test image is built with `CALENDAR_TEST_ACCESS_TOKEN_SECONDS=3` (Dockerfile build arg, `testAccessTokenSeconds` in `src/config.ts`) so renewal happens within a test; release images leave it empty. On Docker Desktop the push to the throwaway registry fails and the local image's digest is used (needs the containerd image store). Bump the OllinOne commit in `scripts/seam2.sh`, `scripts/check-package.sh` and `test/seam2/go.mod` together.
- `test/harness/`: `startCalendar` (in-process Calendar on a free port), `startStandInHub` (OIDC Provider whose discovery URL is on a different origin from the issuer, with Users, Restriction, deletion, refresh failures and recorded requests; Notice signer with a test Ed25519 key; its `clock` is shared with Calendar), `calendar.browser()` (a cookie-keeping `Browser` that reaches Calendar at `config.appUrl`), `signIn` (open a page and sign in at the Hub), `createTestDatabase` (fresh real Postgres database per test), `TestClock`, `startDatabaseProxy` (a database that is unreachable until told otherwise), `manifest` (the parsed package, so tests use its paths).

## Rules for tests

- Test only through HTTP, as a browser, the Hub, a guest or a booker would. Don't assert on tables or internal modules.
- Every test gets its own database from `createTestDatabase()`.
- Extend the stand-in Hub rather than mocking Calendar's internals. It must keep behaving like the real Hub (see OllinOne `internal/oidcprovider/`); seam 2 (real Hub) tests catch drift.

## Writing code

- Imports use `.ts` extensions; only erasable TypeScript syntax (no enums, namespaces or parameter properties), so `node src/main.ts` works.
- Build every absolute URL from `config.appUrl`. Read env only in `src/config.ts`.
- `/healthz` must never touch the Hub or the database and must reveal nothing.
- Raise `dataVersion` in `apps/calendar/ollinone.yaml` whenever a migration changes the data's shape. Migrations must be safe on data from any earlier version.

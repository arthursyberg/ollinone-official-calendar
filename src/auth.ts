import { eq, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";
import type { Clock } from "./clock.ts";
import type { Config } from "./config.ts";
import { signIns } from "./db/schema.ts";
import { CALLBACK_PATH, SignInFailed, type HubSignIn } from "./hub-sign-in.ts";
import { localeFrom } from "./i18n.ts";
import { hubUnavailablePage, signInFailedPage } from "./pages.ts";
import type { Sessions, User } from "./sessions.ts";

/** `user` is the signed-in User; `session` their session cookie (e.g. to tie a stream to the session). */
export type AuthEnv = { Variables: { user: User; session: string } };

const SESSION_COOKIE = "calendar_session";
const SIGN_IN_COOKIE = "calendar_sign_in";
/** Set by a sign-in that just came back from the Hub: the next page load needn't ask it again. */
const HUB_CHECKED_COOKIE = "calendar_hub_checked";
const HUB_CHECKED_SECONDS = 60;
const SIGN_IN_MS = 10 * 60 * 1000;
// The session lives as long as the Hub keeps renewing it; the cookie just
// has to outlast a refresh token (30 days from last use), so it slides.
const SESSION_COOKIE_SECONDS = 30 * 24 * 60 * 60;
const API_PREFIX = "/api/";

export interface AuthDeps {
  config: Config;
  clock: Clock;
  db: NodePgDatabase;
  hub: HubSignIn;
  sessions: Sessions;
  log: (message: string) => void;
  /** Runs after every successful sign-in, before the browser returns (e.g. to set up a new User). */
  onSignIn?: (user: Pick<User, "sub" | "username">) => Promise<void>;
}

/**
 * Sign-in and its callback. These work without a session; every other
 * route goes through `requireSession`.
 *
 * Calendar follows whoever is signed in to the Hub in this browser, and
 * has no sign-out of its own. The Hub doesn't tell Apps when someone signs
 * out of it or another User signs in (it keeps Apps' tokens), and its
 * session cookie is the Hub's alone, so every page load asks it again
 * (`followHub`). A browser signed in to the Hub comes straight back: the
 * same User keeps their session, another User's replaces it. One signed
 * out of the Hub gets the Hub's sign-in page, and every page load does
 * again (its old session lingers, unused by the page, until someone signs
 * in). Pages already open keep working until they load again; a
 * Restricted or deleted User is shut out of them at the next renewal. With
 * the Hub unreachable before sign-in could start, a browser that has a
 * live session keeps it.
 */
export function authRoutes(deps: AuthDeps): Hono {
  const { config, clock, db, hub, sessions } = deps;
  const cookies = cookieOptions(config);
  const routes = new Hono();

  routes.get("/auth/sign-in", async (c) => {
    const returnTo = safeReturnTo(c.req.query("return_to"));
    let started;
    try {
      started = await hub.start();
    } catch (error) {
      deps.log(`sign-in: can't reach the Hub: ${(error as Error).message}`);
      return (await keepSession(c, returnTo)) ?? c.html(hubUnavailablePage(), 503);
    }
    const now = clock.now();
    await db.delete(signIns).where(lt(signIns.createdAt, new Date(now.getTime() - SIGN_IN_MS)));
    await db.insert(signIns).values({
      state: started.state,
      codeVerifier: started.codeVerifier,
      nonce: started.nonce,
      returnTo,
      createdAt: now,
    });
    setCookie(c, SIGN_IN_COOKIE, started.state, { ...cookies, maxAge: SIGN_IN_MS / 1000 });
    return c.redirect(started.url, 302);
  });

  routes.get(CALLBACK_PATH, async (c) => {
    const state = c.req.query("state");
    const bound = getCookie(c, SIGN_IN_COOKIE);
    deleteCookie(c, SIGN_IN_COOKIE, cookies);
    // The sign-in must come back to the browser that started it.
    if (!state || state !== bound) return c.html(signInFailedPage(), 400);
    const [pending] = await db.delete(signIns).where(eq(signIns.state, state)).returning();
    if (!pending || pending.createdAt.getTime() < clock.now().getTime() - SIGN_IN_MS) {
      return c.html(signInFailedPage(), 400);
    }

    // The callback URL as the browser saw it: built from the App's address,
    // not from whatever Host the request arrived with.
    const callbackUrl = new URL(`${config.appUrl}${CALLBACK_PATH}${new URL(c.req.url).search}`);
    let tokens;
    try {
      tokens = await hub.finish(callbackUrl, pending);
    } catch (error) {
      if (error instanceof SignInFailed) {
        deps.log(`sign-in refused: ${error.message}`);
        return c.html(signInFailedPage(), 400);
      }
      deps.log(`sign-in: can't reach the Hub: ${(error as Error).message}`);
      return c.html(hubUnavailablePage(), 503);
    }

    // Whoever the Hub says this is now: the same User keeps their session,
    // anyone else replaces the one this browser had.
    const session = await sessions.signedIn(getCookie(c, SESSION_COOKIE), tokens, localeFrom(c.req.header("accept-language")));
    await deps.onSignIn?.({ sub: tokens.sub, username: tokens.username });
    setCookie(c, SESSION_COOKIE, session, { ...cookies, maxAge: SESSION_COOKIE_SECONDS });
    setCookie(c, HUB_CHECKED_COOKIE, "1", { ...cookies, maxAge: HUB_CHECKED_SECONDS });
    return c.redirect(pending.returnTo, 302);
  });

  /** With the Hub out of reach: back to `returnTo` on the session the browser has, if it's live. */
  async function keepSession(c: Context, returnTo: string): Promise<Response | null> {
    const current = await sessions.currentUser(getCookie(c, SESSION_COOKIE));
    if (current.status !== "signed-in") return null;
    setCookie(c, HUB_CHECKED_COOKIE, "1", { ...cookies, maxAge: HUB_CHECKED_SECONDS });
    return c.redirect(returnTo, 302);
  }

  return routes;
}

/**
 * For the page (`/`), after `requireSession`: lets it through once just
 * after a sign-in came back from the Hub (or found it out of reach);
 * otherwise goes to sign-in, to ask the Hub who this is now.
 */
export function followHub(deps: Pick<AuthDeps, "config">): MiddlewareHandler<AuthEnv> {
  const cookies = cookieOptions(deps.config);
  return async (c, next) => {
    if (getCookie(c, HUB_CHECKED_COOKIE)) {
      deleteCookie(c, HUB_CHECKED_COOKIE, cookies);
      await next();
      return;
    }
    c.header("cache-control", "no-store");
    return startSignIn(c);
  };
}

/**
 * Lets a request through only with a live session, renewing it with the
 * Hub first if its access token has run out. Without one, the JSON API
 * answers 401 `{"error":"sign_in_required"}`, and pages start sign-in and
 * come back afterwards.
 */
export function requireSession(deps: AuthDeps): MiddlewareHandler<AuthEnv> {
  const cookies = cookieOptions(deps.config);
  const phoneClientId = `phone:${deps.config.oidc.clientId}`;
  return async (c, next) => {
    const api = c.req.path.startsWith(API_PREFIX);
    const bearer = api ? bearerToken(c.req.header("authorization")) : undefined;
    if (bearer !== undefined) {
      if (!bearer) return c.json({ error: "sign_in_required" }, 401);
      const introspected = await deps.hub.introspect(bearer);
      if (introspected.outcome === "unavailable") {
        c.header("retry-after", "5");
        return c.json({ error: "hub_unavailable" }, 503);
      }
      if (introspected.outcome !== "active" || introspected.clientId !== phoneClientId) {
        return c.json({ error: "sign_in_required" }, 401);
      }
      const user = await deps.sessions.resolveUser(
        introspected.sub,
        introspected.username,
        localeFrom(c.req.header("accept-language")),
      );
      await deps.onSignIn?.({ sub: user.sub, username: user.username });
      c.set("user", user);
      c.set("session", "");
      await next();
      return;
    }

    const cookie = getCookie(c, SESSION_COOKIE);
    const current = await deps.sessions.currentUser(cookie);

    if (current.status === "signed-in") {
      c.set("user", current.user);
      c.set("session", cookie!);
      await next();
      return;
    }
    if (current.status === "hub-unavailable") {
      c.header("retry-after", "5");
      return api ? c.json({ error: "hub_unavailable" }, 503) : c.html(hubUnavailablePage(), 503);
    }

    if (cookie) deleteCookie(c, SESSION_COOKIE, cookies);
    if (api) return c.json({ error: "sign_in_required" }, 401);
    if (c.req.method !== "GET") return c.text("sign in required", 401);
    return startSignIn(c);
  };
}

function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer(?:\s+(.*))?$/i.exec(header);
  return match ? (match[1] ?? "").trim() : undefined;
}

function startSignIn(c: Context) {
  const url = new URL(c.req.url);
  return c.redirect(`/auth/sign-in?return_to=${encodeURIComponent(url.pathname + url.search)}`, 302);
}

function cookieOptions(config: Config): CookieOptions {
  return { path: "/", httpOnly: true, sameSite: "Lax", secure: config.appUrl.startsWith("https://") };
}

/**
 * Only paths on Calendar itself: anything else (another origin, `//host`,
 * `/\host`, control characters) returns to `/`.
 */
export function safeReturnTo(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return "/";
  return value;
}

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
import { hubUnavailablePage, signedOutPage, signInFailedPage } from "./pages.ts";
import type { Sessions, User } from "./sessions.ts";

/** `user` is the signed-in User; `session` their session cookie (e.g. to tie a stream to the session). */
export type AuthEnv = { Variables: { user: User; session: string } };

const SESSION_COOKIE = "calendar_session";
const SIGN_IN_COOKIE = "calendar_sign_in";
const SIGNED_OUT_COOKIE = "calendar_signed_out";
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
 * Sign-in, its callback and sign-out. These work without a session; every
 * other route goes through `requireSession`.
 */
export function authRoutes(deps: AuthDeps): Hono {
  const { config, clock, db, hub, sessions } = deps;
  const cookies = cookieOptions(config);
  const routes = new Hono();

  routes.get("/auth/sign-in", async (c) => {
    let started;
    try {
      started = await hub.start();
    } catch (error) {
      deps.log(`sign-in: can't reach the Hub: ${(error as Error).message}`);
      return c.html(hubUnavailablePage(), 503);
    }
    const now = clock.now();
    await db.delete(signIns).where(lt(signIns.createdAt, new Date(now.getTime() - SIGN_IN_MS)));
    await db.insert(signIns).values({
      state: started.state,
      codeVerifier: started.codeVerifier,
      nonce: started.nonce,
      returnTo: safeReturnTo(c.req.query("return_to")),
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

    const session = await sessions.create(tokens, localeFrom(c.req.header("accept-language")));
    await deps.onSignIn?.({ sub: tokens.sub, username: tokens.username });
    setCookie(c, SESSION_COOKIE, session, { ...cookies, maxAge: SESSION_COOKIE_SECONDS });
    deleteCookie(c, SIGNED_OUT_COOKIE, cookies);
    return c.redirect(pending.returnTo, 302);
  });

  // Ends Calendar in every browser: every session of the User goes at
  // once, before anything that could fail, so a shared computer is never
  // left signed in. Then the Hub's end-session deletes the tokens Calendar
  // holds there; when the Hub can't be reached for its address, the
  // signed-out page says so. It doesn't sign the User out of the Hub, and
  // never starts a sign-in on its own.
  routes.post("/auth/sign-out", async (c) => {
    const idToken = await sessions.endEverywhere(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, cookies);
    setCookie(c, SIGNED_OUT_COOKIE, "1", cookies);
    if (!idToken) return c.redirect("/", 303);
    let endSession: string;
    try {
      endSession = await hub.endSessionUrl(idToken);
    } catch (error) {
      deps.log(`sign-out: can't reach the Hub: ${(error as Error).message}`);
      return c.html(signedOutPage({ hubUnreachable: true }));
    }
    return c.redirect(endSession, 303);
  });

  return routes;
}

/**
 * Lets a request through only with a live session, renewing it with the
 * Hub first if its access token has run out. Without one, the JSON API
 * answers 401 `{"error":"sign_in_required"}`, `/` shows the signed-out page
 * after a sign-out, and other pages start sign-in and come back afterwards.
 */
export function requireSession(deps: AuthDeps): MiddlewareHandler<AuthEnv> {
  const cookies = cookieOptions(deps.config);
  return async (c, next) => {
    const cookie = getCookie(c, SESSION_COOKIE);
    const current = await deps.sessions.currentUser(cookie);
    const api = c.req.path.startsWith(API_PREFIX);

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
    if (c.req.path === "/" && getCookie(c, SIGNED_OUT_COOKIE)) return c.html(signedOutPage());
    return startSignIn(c);
  };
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

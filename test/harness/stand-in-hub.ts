import { createHash, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { createAdaptorServer } from "@hono/node-server";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { html } from "hono/html";
import { TestClock } from "./clock.ts";
import { manifest } from "./manifest.ts";

/**
 * A stand-in for the OllinOne Hub, following the App Package contract
 * (OllinOne `docs/app-package.md`) and its OIDC Provider
 * (`internal/oidcprovider/`).
 *
 * Like the real Hub it has two faces:
 * - a public origin (the issuer, `https://hub.<domain>/oidc`, and the
 *   endpoints a browser visits), and
 * - an internal origin (`http://hub.home.arpa:8082`) where Apps fetch the
 *   discovery document and call the server-side endpoints.
 * The discovery document therefore sits at a different origin from the
 * issuer, which is what trips up generic OIDC clients.
 *
 * As the real Hub does, it issues codes only with PKCE S256 and only for
 * registered redirect URIs, gives 15-minute access tokens and 1-hour RS256
 * ID tokens carrying `preferred_username`, rotates refresh tokens (reuse is
 * `invalid_grant`), answers `invalid_grant` for Restricted and deleted Users,
 * and on end-session deletes every token the App holds for that User.
 * Time comes from `clock`, which Calendar shares in tests.
 *
 * It also signs Notices with a test Ed25519 key, as the Hub does.
 */
export interface StandInHub {
  /** Public issuer, e.g. `http://127.0.0.1:1234/oidc`. */
  issuer: string;
  /** The Hub's public origin (where its sign-in page lives). */
  publicOrigin: string;
  /** Internal discovery URL, on a different origin from the issuer. */
  discoveryUrl: string;
  /** Standard base64 of the raw 32-byte Notice public key (`OLLINONE_NOTICE_KEY`). */
  noticeKey: string;
  /** The Hub's time, which Calendar shares in tests. */
  clock: TestClock;

  /** Registers an installed App as an OIDC client, the way install does. */
  registerApp(app: RegisteredApp): void;
  /** Creates a Hub User and returns their `sub`. */
  addUser(username: string): string;
  renameUser(sub: string, username: string): void;
  /** Restricts the User out of every App: sign-in refused, refresh `invalid_grant`, tokens kept. */
  restrict(sub: string): void;
  unrestrict(sub: string): void;
  /**
   * The User signs out of the Hub in every browser. As on the real Hub,
   * only the Hub's own sessions end: tokens it gave Apps keep working
   * (renewal still succeeds), so an App finds out only by asking the Hub
   * to sign the browser in again.
   */
  signOut(sub: string): void;
  /** How many refresh tokens the Hub still holds for the User (Apps drop theirs by revoking them). */
  refreshTokensFor(sub: string): number;
  /** Deletes the User, which deletes all their tokens at once. (The Notice comes later.) */
  deleteUser(sub: string): void;
  /**
   * Brings a deleted User back with the same `sub`, as restoring a Hub
   * backup would. Lets a test sign in as an erased User and see that
   * Calendar kept nothing of theirs.
   */
  restoreUser(sub: string, username: string): void;
  /**
   * Makes refresh-token grants fail without `invalid_grant`: `server_error`
   * answers 500 `{"error":"server_error"}`, `no_answer` drops the connection.
   * `null` puts things back.
   */
  failRefresh(mode: "server_error" | "no_answer" | null): void;
  /** Delay before answering each refresh grant, so concurrent renewals overlap. */
  refreshDelayMs: number;
  /** While true, the discovery document answers 503 (the Hub is down or still starting). */
  discoveryDown: boolean;
  /** For the local demo: a browser not signed in to the Hub goes through as this User, with no form. */
  signInAs?: string;

  /** What Apps sent to the authorization endpoint, oldest first. */
  authorizeRequests: URLSearchParams[];
  /** What Apps sent to the token endpoint (form fields plus `client_auth`), oldest first. */
  tokenRequests: Record<string, string>[];
  /** What Apps sent to the introspection endpoint (form fields plus `client_auth`), oldest first. */
  introspectRequests: Record<string, string>[];
  /** What browsers sent to end-session, oldest first. */
  endSessionRequests: URLSearchParams[];
  /** How many times the discovery document was fetched. */
  discoveryRequests: number;

  /** Signs and POSTs a Notice to an App, the way the Hub delivers one. */
  sendNotice(app: NoticeTarget, notice?: Partial<Notice>, options?: SendNoticeOptions): Promise<Response>;
  /** Issues a Sister App access/refresh token pair for `sub` (defaults to `phone:${manifest.id}`). */
  issuePhoneToken(sub: string, options?: { clientId?: string }): { accessToken: string; refreshToken: string };
  /** Revokes an access or refresh token (and any access tokens tied to it). */
  revokeToken(token: string): void;
  stop(): Promise<void>;
}

export interface RegisteredApp {
  clientId: string;
  clientSecret: string;
  /** `https://<app address>`, no trailing slash. */
  appUrl: string;
}

/** What the Hub needs to know about an installed App to send it a Notice. */
export interface NoticeTarget {
  url: string;
  config: { oidc: { clientId: string } };
}

/** The Notice body, with fields in the Hub's order. */
export interface Notice {
  id: string;
  type: string;
  app: string;
  subject: string;
  deletedAt: string;
  sentAt: string;
}

export interface SendNoticeOptions {
  /** Override the `OllinOne-Signature` header; `null` leaves it out. */
  signature?: string | null;
  /** Sign with a key the App doesn't know. */
  signWith?: "hub-key" | "another-key";
  /** Change the body after signing it. */
  tamper?: boolean;
  /** Send (and sign) these bytes instead of the JSON Notice. */
  rawBody?: string;
}

interface User {
  sub: string;
  username: string;
  restricted: boolean;
}

interface SignInRequest {
  clientId: string;
  redirectUri: string;
  state: string | undefined;
  nonce: string | undefined;
  scope: string[];
  codeChallenge: string;
}

interface Code extends SignInRequest {
  sub: string;
  expiresAt: number;
}

interface RefreshToken {
  sub: string;
  clientId: string;
  scope: string[];
}

interface AccessToken {
  sub: string;
  clientId: string;
  /** The App allowed to introspect this token; defaults to `clientId`. */
  appId?: string;
  expiresAt: number;
  refreshToken: string | undefined;
}

const ACCESS_TOKEN_MS = 15 * 60 * 1000;
const ID_TOKEN_MS = 60 * 60 * 1000;
const SIGN_IN_REQUEST_MS = 10 * 60 * 1000;
/** The Hub's own session cookie, on its public origin (`openPage` carries it into a real browser). */
export const HUB_SESSION_COOKIE = "hub_session";

export async function startStandInHub(options: { clock?: TestClock } = {}): Promise<StandInHub> {
  const clock = options.clock ?? new TestClock();
  const noticeKeys = generateKeyPairSync("ed25519");
  const otherKeys = generateKeyPairSync("ed25519");
  const idTokenKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });

  const apps = new Map<string, RegisteredApp>();
  const users = new Map<string, User>();
  const signInRequests = new Map<string, SignInRequest & { expiresAt: number }>();
  const codes = new Map<string, Code>();
  const refreshTokens = new Map<string, RefreshToken>();
  const accessTokens = new Map<string, AccessToken>();
  /** Users who signed out of the Hub since their Hub session cookie was set. */
  const signedOutOfHub = new Set<string>();
  let nextSub = 42;
  let refreshFailure: "server_error" | "no_answer" | null = null;

  const publicFace = new Hono();
  const internalFace = new Hono();

  const publicServer = await listen(publicFace);
  const internalServer = await listen(internalFace);
  const publicOrigin = origin(publicServer);
  const internalOrigin = origin(internalServer);
  const issuer = `${publicOrigin}/oidc`;

  const hub: StandInHub = {
    issuer,
    publicOrigin,
    discoveryUrl: `${internalOrigin}/oidc/.well-known/openid-configuration`,
    noticeKey: rawEd25519PublicKey(noticeKeys.publicKey).toString("base64"),
    clock,
    refreshDelayMs: 0,
    discoveryDown: false,
    authorizeRequests: [],
    tokenRequests: [],
    introspectRequests: [],
    endSessionRequests: [],
    discoveryRequests: 0,

    registerApp(app) {
      apps.set(app.clientId, app);
    },
    addUser(username) {
      const sub = String(nextSub++);
      users.set(sub, { sub, username, restricted: false });
      return sub;
    },
    renameUser(sub, username) {
      users.get(sub)!.username = username;
    },
    restrict(sub) {
      users.get(sub)!.restricted = true;
    },
    unrestrict(sub) {
      users.get(sub)!.restricted = false;
    },
    signOut(sub) {
      signedOutOfHub.add(sub);
    },
    refreshTokensFor(sub) {
      return [...refreshTokens.values()].filter((t) => t.sub === sub).length;
    },
    deleteUser(sub) {
      users.delete(sub);
      deleteTokens((t) => t.sub === sub);
    },
    restoreUser(sub, username) {
      users.set(sub, { sub, username, restricted: false });
    },
    failRefresh(mode) {
      refreshFailure = mode;
    },

    async sendNotice(app, partial = {}, options = {}) {
      const subject = partial.subject ?? "42";
      const type = partial.type ?? "user.deleted";
      const notice: Notice = {
        id: partial.id ?? `${type}/${subject}`,
        type,
        app: partial.app ?? app.config.oidc.clientId,
        subject,
        deletedAt: partial.deletedAt ?? "2026-06-14T09:00:00Z",
        sentAt: partial.sentAt ?? "2026-06-15T09:00:00Z",
      };
      const body = options.rawBody ?? JSON.stringify(notice);
      const key = options.signWith === "another-key" ? otherKeys.privateKey : noticeKeys.privateKey;
      const signature =
        options.signature !== undefined ? options.signature : sign(null, Buffer.from(body), key).toString("base64");
      const sent = options.tamper ? body.replace(`"subject":"${subject}"`, `"subject":"${subject}0"`) : body;

      const headers: Record<string, string> = { "content-type": "application/json" };
      if (signature !== null) headers["ollinone-signature"] = signature;
      return fetch(`${app.url}${manifest.notices.endpoint}`, { method: "POST", headers, body: sent });
    },

    issuePhoneToken(sub, options = {}) {
      const clientId = options.clientId ?? `phone:${manifest.id}`;
      const refreshToken = token();
      refreshTokens.set(refreshToken, { sub, clientId, scope: ["openid", "profile", "offline_access"] });
      const accessToken = token();
      accessTokens.set(accessToken, {
        sub,
        clientId,
        appId: manifest.id,
        expiresAt: now() + ACCESS_TOKEN_MS,
        refreshToken,
      });
      return { accessToken, refreshToken };
    },

    revokeToken(tok) {
      accessTokens.delete(tok);
      if (refreshTokens.delete(tok)) {
        for (const [id, t] of accessTokens) if (t.refreshToken === tok) accessTokens.delete(id);
      }
    },

    async stop() {
      await Promise.all([close(publicServer), close(internalServer)]);
    },
  };

  const now = () => clock.now().getTime();

  function deleteTokens(match: (t: { sub: string; clientId: string }) => boolean) {
    for (const [id, t] of refreshTokens) if (match(t)) refreshTokens.delete(id);
    for (const [id, t] of accessTokens) if (match(t)) accessTokens.delete(id);
  }

  function idToken(sub: string, clientId: string, nonce?: string): string {
    const user = users.get(sub)!;
    const iat = Math.floor(now() / 1000);
    return signJwt(idTokenKeys.privateKey, {
      iss: issuer,
      sub,
      aud: clientId,
      exp: iat + ID_TOKEN_MS / 1000,
      iat,
      ...(nonce ? { nonce } : {}),
      preferred_username: user.username,
      name: user.username,
    });
  }

  function issueTokens(sub: string, clientId: string, scope: string[], nonce?: string) {
    const refreshToken = scope.includes("offline_access") ? token() : undefined;
    if (refreshToken) refreshTokens.set(refreshToken, { sub, clientId, scope });
    const accessToken = token();
    accessTokens.set(accessToken, { sub, clientId, expiresAt: now() + ACCESS_TOKEN_MS, refreshToken });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_MS / 1000,
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
      id_token: idToken(sub, clientId, nonce),
    };
  }

  // --- Internal face: what Apps' servers call. ---

  internalFace.get("/oidc/.well-known/openid-configuration", (c) => {
    hub.discoveryRequests++;
    if (hub.discoveryDown) return c.text("starting", 503);
    return c.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      end_session_endpoint: `${issuer}/end_session`,
      token_endpoint: `${internalOrigin}/oidc/oauth/token`,
      userinfo_endpoint: `${internalOrigin}/oidc/userinfo`,
      introspection_endpoint: `${internalOrigin}/oidc/oauth/introspect`,
      revocation_endpoint: `${internalOrigin}/oidc/revoke`,
      jwks_uri: `${internalOrigin}/oidc/keys`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      scopes_supported: ["openid", "profile", "offline_access"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      code_challenge_methods_supported: ["S256"],
    });
  });

  internalFace.get("/oidc/keys", (c) =>
    c.json({ keys: [{ ...idTokenKeys.publicKey.export({ format: "jwk" }), kid: "stand-in", use: "sig", alg: "RS256" }] }),
  );

  internalFace.post("/oidc/oauth/token", async (c) => {
    const form = Object.fromEntries(new URLSearchParams(await c.req.text()));
    const auth = clientAuth(c.req.header("authorization"), form);
    hub.tokenRequests.push({ ...form, client_auth: auth.method });
    const app = auth.clientId ? apps.get(auth.clientId) : undefined;
    if (!app || app.clientSecret !== auth.secret) return c.json({ error: "invalid_client" }, 401);

    if (form.grant_type === "authorization_code") {
      const code = codes.get(form.code ?? "");
      codes.delete(form.code ?? "");
      if (
        !code ||
        code.expiresAt <= now() ||
        code.clientId !== app.clientId ||
        code.redirectUri !== form.redirect_uri ||
        s256(form.code_verifier ?? "") !== code.codeChallenge ||
        !users.has(code.sub)
      ) {
        return c.json({ error: "invalid_grant" }, 400);
      }
      return c.json(issueTokens(code.sub, app.clientId, code.scope, code.nonce));
    }

    if (form.grant_type === "refresh_token") {
      if (hub.refreshDelayMs) await sleep(hub.refreshDelayMs);
      if (refreshFailure === "no_answer") {
        (c.env as { incoming: IncomingMessage }).incoming.socket.destroy();
        return c.body(null, 500);
      }
      if (refreshFailure === "server_error") return c.json({ error: "server_error" }, 500);
      const old = refreshTokens.get(form.refresh_token ?? "");
      if (!old || old.clientId !== app.clientId) return c.json({ error: "invalid_grant" }, 400);
      // A Restricted User's refresh fails but the token survives (the
      // Hub's transaction rolls back), so lifting the Restriction works.
      if (users.get(old.sub)?.restricted) return c.json({ error: "invalid_grant" }, 400);
      // Rotation: the old refresh token and access tokens issued with it die.
      refreshTokens.delete(form.refresh_token!);
      for (const [id, t] of accessTokens) if (t.refreshToken === form.refresh_token) accessTokens.delete(id);
      return c.json(issueTokens(old.sub, app.clientId, old.scope));
    }

    return c.json({ error: "unsupported_grant_type" }, 400);
  });

  internalFace.post("/oidc/oauth/introspect", async (c) => {
    const form = Object.fromEntries(new URLSearchParams(await c.req.text()));
    const auth = clientAuth(c.req.header("authorization"), form);
    hub.introspectRequests.push({ ...form, client_auth: auth.method });
    const app = auth.clientId ? apps.get(auth.clientId) : undefined;
    if (auth.method !== "client_secret_basic" || !app || app.clientSecret !== auth.secret) {
      return c.json({ error: "invalid_client" }, 401);
    }

    const access = accessTokens.get(form.token ?? "");
    const user = access ? users.get(access.sub) : undefined;
    if (
      !access ||
      (access.appId ?? access.clientId) !== app.clientId ||
      access.expiresAt <= now() ||
      !user ||
      user.restricted
    ) {
      return c.json({ active: false });
    }
    return c.json({
      active: true,
      sub: access.sub,
      client_id: access.clientId,
      preferred_username: user.username,
      name: user.username,
      exp: Math.floor(access.expiresAt / 1000),
    });
  });

  internalFace.post("/oidc/revoke", async (c) => {
    const form = Object.fromEntries(new URLSearchParams(await c.req.text()));
    const auth = clientAuth(c.req.header("authorization"), form);
    const app = auth.clientId ? apps.get(auth.clientId) : undefined;
    if (!app || app.clientSecret !== auth.secret) return c.json({ error: "invalid_client" }, 401);
    const refresh = refreshTokens.get(form.token ?? "");
    if (refresh?.clientId === app.clientId) {
      refreshTokens.delete(form.token!);
      for (const [id, t] of accessTokens) if (t.refreshToken === form.token) accessTokens.delete(id);
    }
    return c.body(null, 200);
  });

  // --- Public face: what browsers visit. ---

  publicFace.get("/oidc/authorize", (c) => {
    const q = new URL(c.req.url).searchParams;
    hub.authorizeRequests.push(q);
    const app = apps.get(q.get("client_id") ?? "");
    const redirectUri = q.get("redirect_uri") ?? "";
    const registered = app && manifest.oidc.redirectPaths.some((p) => `${app.appUrl}${p}` === redirectUri);
    // Unknown client or redirect: an error page at the Hub, never a redirect.
    if (!app || !registered) return c.text("unknown client or redirect_uri", 400);

    const state = q.get("state") ?? undefined;
    const fail = (error: string) => {
      const to = new URL(redirectUri);
      to.searchParams.set("error", error);
      if (state) to.searchParams.set("state", state);
      return c.redirect(to.toString(), 302);
    };
    if (q.get("response_type") !== "code") return fail("unsupported_response_type");
    const mode = q.get("response_mode");
    if (mode !== null && mode !== "query") return fail("invalid_request");
    if (q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) return fail("invalid_request");
    const scope = (q.get("scope") ?? "").split(" ").filter(Boolean);
    if (!scope.includes("openid")) return fail("invalid_scope");

    const id = token();
    signInRequests.set(id, {
      clientId: app.clientId,
      redirectUri,
      state,
      nonce: q.get("nonce") ?? undefined,
      scope,
      codeChallenge: q.get("code_challenge")!,
      expiresAt: now() + SIGN_IN_REQUEST_MS,
    });
    return c.redirect(`${publicOrigin}/app-sign-in?request=${id}`, 302);
  });

  // The Hub's sign-in page for an App. A browser already signed in to the
  // Hub goes straight through; otherwise it shows a form.
  publicFace.get("/app-sign-in", (c) => {
    const id = c.req.query("request") ?? "";
    const cookie = getCookie(c, HUB_SESSION_COOKIE) ?? "";
    const signedIn = signedOutOfHub.has(cookie) ? undefined : users.get(cookie);
    if (signedIn) return approve(c, id, signedIn);
    const preset = hub.signInAs && [...users.values()].find((u) => u.username === hub.signInAs);
    if (preset) return approve(c, id, preset);
    return c.html(html`<!doctype html>
      <title>Sign in to your Hub</title>
      <form method="post" action="/app-sign-in?request=${id}">
        <input name="username" />
        <button>Sign in</button>
      </form>`);
  });

  // Signing in at the Hub itself, not on the way to an App (as when another
  // User signs in at the Hub in the same browser).
  publicFace.post("/sign-in", async (c) => {
    const username = (await c.req.parseBody()).username;
    const user = [...users.values()].find((u) => u.username === username);
    if (!user) return c.text("unknown user", 401);
    signedOutOfHub.delete(user.sub);
    setCookie(c, HUB_SESSION_COOKIE, user.sub, { path: "/", httpOnly: true, sameSite: "Lax" });
    return c.html(html`<!doctype html><title>Your Hub</title><p>Signed in as ${user.username}</p>`);
  });

  publicFace.post("/app-sign-in", async (c) => {
    const id = c.req.query("request") ?? "";
    const username = (await c.req.parseBody()).username;
    const user = [...users.values()].find((u) => u.username === username);
    if (!user) return c.text("unknown user", 401);
    signedOutOfHub.delete(user.sub);
    setCookie(c, HUB_SESSION_COOKIE, user.sub, { path: "/", httpOnly: true, sameSite: "Lax" });
    return approve(c, id, user);
  });

  function approve(c: Context, id: string, user: User) {
    const request = signInRequests.get(id);
    if (!request || request.expiresAt <= now()) return c.text("sign-in request expired", 400);
    // Restricted Users are refused here and never reach the App.
    if (user.restricted) return c.text("app_not_allowed", 403);
    signInRequests.delete(id);
    const code = token();
    codes.set(code, { ...request, sub: user.sub, expiresAt: now() + 60_000 });
    const to = new URL(request.redirectUri);
    to.searchParams.set("code", code);
    if (request.state) to.searchParams.set("state", request.state);
    return c.redirect(to.toString(), 302);
  }

  publicFace.get("/oidc/end_session", (c) => {
    const q = new URL(c.req.url).searchParams;
    hub.endSessionRequests.push(q);
    // An expired hint is accepted, as zitadel does; a forged one is not.
    const claims = verifyJwt(idTokenKeys.publicKey, q.get("id_token_hint") ?? "");
    if (!claims) return c.text("invalid id_token_hint", 400);
    const app = apps.get(String(claims.aud));
    if (!app) return c.text("unknown client", 400);
    const redirect = q.get("post_logout_redirect_uri");
    if (redirect !== null && redirect !== `${app.appUrl}/`) return c.text("post_logout_redirect_uri not allowed", 400);
    // Ends the App in every browser; the Hub sign-in itself stays.
    deleteTokens((t) => t.sub === claims.sub && t.clientId === app.clientId);
    if (redirect === null) return c.text("signed out");
    const to = new URL(redirect);
    if (q.get("state")) to.searchParams.set("state", q.get("state")!);
    return c.redirect(to.toString(), 302);
  });

  return hub;
}

function clientAuth(
  header: string | undefined,
  form: Record<string, string>,
): { method: string; clientId?: string; secret?: string } {
  if (header?.startsWith("Basic ")) {
    const [id = "", secret = ""] = Buffer.from(header.slice(6), "base64").toString("utf8").split(":");
    return { method: "client_secret_basic", clientId: decodeURIComponent(id), secret: decodeURIComponent(secret) };
  }
  if (form.client_secret) return { method: "client_secret_post", clientId: form.client_id, secret: form.client_secret };
  return { method: "none", clientId: form.client_id };
}

function token(): string {
  return randomBytes(24).toString("base64url");
}

function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function signJwt(key: KeyObject, payload: Record<string, unknown>): string {
  const header = { alg: "RS256", kid: "stand-in", typ: "JWT" };
  const input = `${b64(header)}.${b64(payload)}`;
  return `${input}.${sign("sha256", Buffer.from(input), key).toString("base64url")}`;
}

function verifyJwt(key: KeyObject, jwt: string): Record<string, unknown> | null {
  const [header, payload, signature] = jwt.split(".");
  if (!header || !payload || !signature) return null;
  if (!verify("sha256", Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, "base64url"))) return null;
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

function b64(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function rawEd25519PublicKey(key: KeyObject): Buffer {
  const jwk = key.export({ format: "jwk" });
  return Buffer.from(jwk.x!, "base64url");
}

async function listen(app: Hono): Promise<Server> {
  const server = createAdaptorServer({ fetch: app.fetch }) as Server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

function origin(server: Server): string {
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

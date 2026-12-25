import * as oauth from "oauth4webapi";
import type { Clock } from "./clock.ts";
import type { Config } from "./config.ts";

/**
 * Hub sign-in: Calendar's OpenID Connect client for the Hub's Provider.
 *
 * Authorization code flow with PKCE S256, scopes `openid profile
 * offline_access`, `response_mode=query`, the client secret at the token
 * endpoint. The issuer is discovered at first use (never at start: the Hub
 * may still be starting) from `OLLINONE_OIDC_DISCOVERY_URL`, whose origin
 * differs from the issuer, and the document is checked against
 * `OLLINONE_OIDC_ISSUER`. Every address Calendar hands the Hub is built
 * from `OLLINONE_APP_URL`.
 */
export interface HubSignIn {
  /** Where to send the browser to sign in, plus what to keep until it returns. */
  start(): Promise<PendingSignIn & { url: string }>;
  /** Completes a sign-in from the callback URL. Throws `SignInFailed` if the Hub or browser refused. */
  finish(callbackUrl: URL, pending: PendingSignIn): Promise<HubTokens>;
  /** Renews with a refresh token. */
  renew(refreshToken: string): Promise<RenewResult>;
  /** Asks the Hub to drop a refresh token Calendar no longer uses. Throws if the Hub can't be reached. */
  revoke(refreshToken: string): Promise<void>;
  /** Introspects a Bearer access token against the Hub's introspection endpoint. */
  introspect(token: string): Promise<IntrospectResult>;
}

export interface PendingSignIn {
  state: string;
  codeVerifier: string;
  nonce: string;
}

export interface HubTokens {
  sub: string;
  username: string;
  refreshToken: string;
  idToken: string;
  /** When the access token runs out. */
  accessExpiresAt: Date;
}

export type RenewResult =
  | { outcome: "renewed"; tokens: { refreshToken: string; idToken: string | undefined; accessExpiresAt: Date } }
  /** The Hub said `invalid_grant`: the session is over (Restricted, deleted, signed out). */
  | { outcome: "refused" }
  /** Any other error or no answer: try again later, the session stands. */
  | { outcome: "unavailable" };

export type IntrospectResult =
  | { outcome: "active"; sub: string; username: string; clientId: string | undefined }
  | { outcome: "inactive" }
  | { outcome: "unavailable" };

export class SignInFailed extends Error {}

/** The sign-in callback; must be in `oidc.redirectPaths` in apps/calendar/ollinone.yaml. */
export const CALLBACK_PATH = "/auth/callback";
const SCOPE = "openid profile offline_access";
const HUB_TIMEOUT_MS = 10_000;

export function createHubSignIn(config: Config, clock: Clock): HubSignIn {
  const redirectUri = `${config.appUrl}${CALLBACK_PATH}`;
  const clientAuth = oauth.ClientSecretBasic(config.oidc.clientSecret);
  // Server-side endpoints are plain HTTP inside the Core.
  const options = { [oauth.allowInsecureRequests]: true, signal: () => AbortSignal.timeout(HUB_TIMEOUT_MS) };

  // The Hub's time is checked against Calendar's clock, not the machine's.
  function client(): oauth.Client {
    return {
      client_id: config.oidc.clientId,
      [oauth.clockSkew]: Math.round((clock.now().getTime() - Date.now()) / 1000),
    };
  }

  // Cached once it succeeds, rediscovered after a failure. Kept in memory only.
  let discovered: Promise<oauth.AuthorizationServer> | undefined;
  function hub(): Promise<oauth.AuthorizationServer> {
    discovered ??= (async () => {
      const res = await fetch(config.oidc.discoveryUrl, { signal: AbortSignal.timeout(HUB_TIMEOUT_MS) });
      return oauth.processDiscoveryResponse(new URL(config.oidc.issuer), res);
    })();
    discovered.catch(() => (discovered = undefined));
    return discovered;
  }

  function accessExpiresAt(result: oauth.TokenEndpointResponse): Date {
    let seconds = result.expires_in ?? 0;
    if (config.testAccessTokenSeconds !== undefined) seconds = Math.min(seconds, config.testAccessTokenSeconds);
    return new Date(clock.now().getTime() + seconds * 1000);
  }

  return {
    async start() {
      const as = await hub();
      if (!as.authorization_endpoint) throw new Error("the Hub has no authorization endpoint");
      const pending = {
        state: oauth.generateRandomState(),
        codeVerifier: oauth.generateRandomCodeVerifier(),
        nonce: oauth.generateRandomNonce(),
      };
      const url = new URL(as.authorization_endpoint);
      url.search = new URLSearchParams({
        client_id: config.oidc.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        response_mode: "query",
        scope: SCOPE,
        state: pending.state,
        nonce: pending.nonce,
        code_challenge: await oauth.calculatePKCECodeChallenge(pending.codeVerifier),
        code_challenge_method: "S256",
      }).toString();
      return { ...pending, url: url.toString() };
    },

    async finish(callbackUrl, pending) {
      const as = await hub();
      let params: URLSearchParams;
      try {
        params = oauth.validateAuthResponse(as, client(), callbackUrl, pending.state);
      } catch (error) {
        throw new SignInFailed((error as Error).message);
      }
      const res = await oauth.authorizationCodeGrantRequest(
        as,
        client(),
        clientAuth,
        params,
        redirectUri,
        pending.codeVerifier,
        options,
      );
      let result: oauth.TokenEndpointResponse;
      try {
        result = await oauth.processAuthorizationCodeResponse(as, client(), res, {
          expectedNonce: pending.nonce,
          requireIdToken: true,
        });
      } catch (error) {
        if (error instanceof oauth.ResponseBodyError) throw new SignInFailed(error.error);
        throw error;
      }
      const claims = oauth.getValidatedIdTokenClaims(result)!;
      if (!result.refresh_token || !result.id_token) throw new SignInFailed("the Hub gave no refresh token");
      return {
        sub: claims.sub,
        username: String(claims.preferred_username ?? claims.sub),
        refreshToken: result.refresh_token,
        idToken: result.id_token,
        accessExpiresAt: accessExpiresAt(result),
      };
    },

    async renew(refreshToken) {
      try {
        const as = await hub();
        const res = await oauth.refreshTokenGrantRequest(as, client(), clientAuth, refreshToken, options);
        const result = await oauth.processRefreshTokenResponse(as, client(), res);
        return {
          outcome: "renewed",
          tokens: {
            // The Hub always rotates; fall back to the old one only if it didn't.
            refreshToken: result.refresh_token ?? refreshToken,
            idToken: result.id_token,
            accessExpiresAt: accessExpiresAt(result),
          },
        };
      } catch (error) {
        // Go by the `error` field, never the HTTP status.
        if (error instanceof oauth.ResponseBodyError && error.error === "invalid_grant") return { outcome: "refused" };
        return { outcome: "unavailable" };
      }
    },

    async revoke(refreshToken) {
      const as = await hub();
      const res = await oauth.revocationRequest(as, client(), clientAuth, refreshToken, options);
      await oauth.processRevocationResponse(res);
    },

    async introspect(token) {
      try {
        const as = await hub();
        const res = await oauth.introspectionRequest(as, client(), clientAuth, token, options);
        const result = await oauth.processIntrospectionResponse(as, client(), res);
        if (!result.active || !result.sub) return { outcome: "inactive" };
        const username = String(result.preferred_username ?? result.username ?? result.sub);
        return { outcome: "active", sub: result.sub, username, clientId: result.client_id };
      } catch (error) {
        if (error instanceof oauth.ResponseBodyError) return { outcome: "inactive" };
        return { outcome: "unavailable" };
      }
    },
  };
}

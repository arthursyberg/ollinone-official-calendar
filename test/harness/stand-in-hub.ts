import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";

/**
 * A stand-in for the OllinOne Hub, following the App Package contract
 * (OllinOne `docs/app-package.md`).
 *
 * Like the real Hub it has two faces:
 * - a public origin (the issuer, `https://hub.<domain>/oidc`, and the
 *   endpoints a browser visits), and
 * - an internal origin (`http://hub.home.arpa:8082`) where Apps fetch the
 *   discovery document and call the server-side endpoints.
 * The discovery document therefore sits at a different origin from the
 * issuer, which is what trips up generic OIDC clients.
 *
 * It also signs Notices with a test Ed25519 key, as the Hub does.
 */
export interface StandInHub {
  /** Public issuer, e.g. `http://127.0.0.1:1234/oidc`. */
  issuer: string;
  /** Internal discovery URL, on a different origin from the issuer. */
  discoveryUrl: string;
  /** Standard base64 of the raw 32-byte Notice public key (`OLLINONE_NOTICE_KEY`). */
  noticeKey: string;
  /** Signs and POSTs a Notice to an App, the way the Hub delivers one. */
  sendNotice(app: NoticeTarget, notice?: Partial<Notice>, options?: SendNoticeOptions): Promise<Response>;
  stop(): Promise<void>;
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

/** Where the manifest's `notices.endpoint` points. */
export const NOTICE_PATH = "/ollinone/notices";

export async function startStandInHub(): Promise<StandInHub> {
  const noticeKeys = generateKeyPairSync("ed25519");
  const otherKeys = generateKeyPairSync("ed25519");
  const idTokenKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });

  const publicFace = new Hono();
  const internalFace = new Hono();

  const publicServer = await listen(publicFace);
  const internalServer = await listen(internalFace);
  const publicOrigin = origin(publicServer);
  const internalOrigin = origin(internalServer);
  const issuer = `${publicOrigin}/oidc`;

  internalFace.get("/oidc/.well-known/openid-configuration", (c) =>
    c.json({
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
    }),
  );

  internalFace.get("/oidc/keys", (c) =>
    c.json({ keys: [{ ...idTokenKeys.publicKey.export({ format: "jwk" }), kid: "stand-in", use: "sig", alg: "RS256" }] }),
  );

  return {
    issuer,
    discoveryUrl: `${internalOrigin}/oidc/.well-known/openid-configuration`,
    noticeKey: rawEd25519PublicKey(noticeKeys.publicKey).toString("base64"),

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
      return fetch(`${app.url}${NOTICE_PATH}`, { method: "POST", headers, body: sent });
    },

    async stop() {
      await Promise.all([close(publicServer), close(internalServer)]);
    },
  };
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

import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import type { Clock } from "../../src/clock.ts";

/**
 * A stand-in for the browsers' push services (FCM, Mozilla autopush,
 * Apple's), which Calendar reaches over the internet. Calendar is given
 * `fetch` from here, which answers for `https://push.test/...` the way a
 * push service does (201 Created; 410 Gone once a subscription has
 * ended) and records what it received: it checks the VAPID authorization
 * (RFC 8292) and decrypts the payload (RFC 8291) with the browser's keys,
 * as the browser would.
 */
export interface PushService {
  /** A new browser subscription, as `PushSubscription.toJSON()` gives it. */
  subscribe(): BrowserSubscription;
  /** Pushes that passed the VAPID check, oldest first. */
  received: ReceivedPush[];
  /** Pushes refused for a bad VAPID authorization or encryption, oldest first. */
  refused: { endpoint: string; reason: string }[];
  /** The subscription has ended (the browser unsubscribed): its endpoint answers 410 from now on. */
  end(endpoint: string): void;
  /** Answers like the push service's `fetch`; anything not on push.test is refused. */
  fetch: typeof fetch;
}

export interface BrowserSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface ReceivedPush {
  endpoint: string;
  /** The decrypted payload, parsed as JSON. */
  payload: Record<string, unknown>;
  /** The VAPID public key (`k=`) the push was signed with. */
  vapidKey: string;
  ttl: number;
}

export const PUSH_ORIGIN = "https://push.test";

export function startPushService(clock: Clock): PushService {
  const subscriptions = new Map<string, { ecdh: ReturnType<typeof createECDH>; auth: Buffer; ended: boolean }>();
  const service: PushService = {
    received: [],
    refused: [],

    subscribe() {
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      const auth = randomBytes(16);
      const endpoint = `${PUSH_ORIGIN}/send/${randomBytes(12).toString("base64url")}`;
      subscriptions.set(endpoint, { ecdh, auth, ended: false });
      return { endpoint, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } };
    },

    end(endpoint) {
      const found = subscriptions.get(endpoint);
      if (found) found.ended = true;
    },

    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin !== PUSH_ORIGIN) throw new TypeError(`fetch failed: ${url.origin} is not the stand-in push service`);
      const endpoint = `${url.origin}${url.pathname}`;
      const subscription = subscriptions.get(endpoint);
      if (request.method !== "POST" || !subscription) return new Response(null, { status: 404 });
      if (subscription.ended) return new Response(null, { status: 410 });

      const refuse = (reason: string) => {
        service.refused.push({ endpoint, reason });
        return new Response(reason, { status: 400 });
      };
      const vapid = checkVapid(request.headers.get("authorization"), url.origin, clock);
      if (typeof vapid !== "object") {
        service.refused.push({ endpoint, reason: vapid });
        return new Response(vapid, { status: 403 });
      }
      if (request.headers.get("content-encoding") !== "aes128gcm") return refuse("content-encoding");
      const ttl = Number(request.headers.get("ttl"));
      if (!Number.isInteger(ttl) || ttl < 0) return refuse("ttl");
      const body = Buffer.from(await request.arrayBuffer());
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(decrypt(body, subscription.ecdh, subscription.auth).toString("utf8"));
      } catch (error) {
        return refuse(`payload: ${(error as Error).message}`);
      }
      service.received.push({ endpoint, payload, vapidKey: vapid.key, ttl });
      return new Response(null, { status: 201 });
    }) as typeof fetch,
  };
  return service;
}

/** Checks `Authorization: vapid t=<JWT>, k=<key>` (RFC 8292); the key, or why it's refused. */
function checkVapid(header: string | null, audience: string, clock: Clock): { key: string } | string {
  const match = /^vapid t=([^,\s]+),\s*k=([A-Za-z0-9_-]+)$/.exec(header ?? "");
  if (!match) return "no vapid authorization";
  const [, jwt, k] = match as unknown as [string, string, string];
  const raw = Buffer.from(k, "base64url");
  if (raw.length !== 65 || raw[0] !== 4) return "bad vapid key";
  const publicKey = createPublicKey({
    key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") },
    format: "jwk",
  });
  const [header64, claims64, signature64] = jwt.split(".");
  if (!header64 || !claims64 || !signature64) return "bad jwt";
  const head = JSON.parse(Buffer.from(header64, "base64url").toString());
  if (head.alg !== "ES256") return "bad jwt alg";
  const ok = verify(
    "sha256",
    Buffer.from(`${header64}.${claims64}`),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature64, "base64url"),
  );
  if (!ok) return "bad jwt signature";
  const claims = JSON.parse(Buffer.from(claims64, "base64url").toString());
  const now = clock.now().getTime() / 1000;
  if (claims.aud !== audience) return "bad jwt audience";
  if (typeof claims.exp !== "number" || claims.exp <= now || claims.exp > now + 24 * 3600) return "bad jwt expiry";
  if (typeof claims.sub !== "string" || !/^(mailto:|https:)/.test(claims.sub)) return "bad jwt subject";
  return { key: k };
}

/** Decrypts an `aes128gcm` Web Push message (RFC 8291, one record) as the browser does. */
function decrypt(body: Buffer, ecdh: ReturnType<typeof createECDH>, auth: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idLength = body[20]!;
  const serverKey = body.subarray(21, 21 + idLength);
  const record = body.subarray(21 + idLength);
  const shared = ecdh.computeSecret(serverKey);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), serverKey]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, auth, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error("no last-record delimiter");
  return padded.subarray(0, end);
}

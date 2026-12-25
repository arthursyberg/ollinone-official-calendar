import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign, type KeyObject } from "node:crypto";
import type { Clock } from "./clock.ts";

/**
 * Web Push: sending one message to one browser through its push service
 * (FCM, Mozilla autopush, Apple's), with a VAPID authorization (RFC 8292)
 * and the payload encrypted for the browser (RFC 8291, `aes128gcm`).
 *
 * The VAPID key pair is derived from the App's secret
 * (`OLLINONE_SECRET_APP_KEY`), so it stays the same across Uninstall and
 * reinstall and browsers' subscriptions keep working.
 */
export interface Push {
  /** The VAPID public key, an uncompressed P-256 point in base64url (`applicationServerKey`). */
  publicKey: string;
  /**
   * Sends `payload` (JSON) to a browser. "gone": the subscription has ended
   * (404/410), so the device should be forgotten; "failed": try later.
   */
  send(device: PushTarget, payload: unknown, ttlSeconds: number): Promise<"sent" | "gone" | "failed">;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushDeps {
  /** The App's secret, 64 hex digits. */
  appKey: string;
  /** The VAPID `sub` claim: how a push service can reach the sender (Calendar's address). */
  contact: string;
  clock: Clock;
  /** How requests reach push services; `fetch` unless a test gives its stand-in. */
  fetch?: typeof fetch;
  log: (message: string) => void;
}

const TIMEOUT_MS = 10_000;
/** How long a VAPID token is good for (at most 24 h, RFC 8292). */
const TOKEN_SECONDS = 12 * 60 * 60;
// The order of P-256, for checking a derived private key is in range.
const P256_ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

export function createPush(deps: PushDeps): Push {
  const { privateKey, publicKey } = vapidKeys(deps.appKey);
  const send = deps.fetch ?? fetch;

  function authorization(endpoint: string): string {
    const audience = new URL(endpoint).origin;
    const exp = Math.floor(deps.clock.now().getTime() / 1000) + TOKEN_SECONDS;
    const head = b64(JSON.stringify({ typ: "JWT", alg: "ES256" }));
    const claims = b64(JSON.stringify({ aud: audience, exp, sub: deps.contact }));
    const signature = sign("sha256", Buffer.from(`${head}.${claims}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
    return `vapid t=${head}.${claims}.${signature.toString("base64url")}, k=${publicKey}`;
  }

  return {
    publicKey,
    async send(device, payload, ttlSeconds) {
      try {
        const res = await send(device.endpoint, {
          method: "POST",
          headers: {
            authorization: authorization(device.endpoint),
            "content-encoding": "aes128gcm",
            "content-type": "application/octet-stream",
            ttl: String(Math.max(0, Math.floor(ttlSeconds))),
            urgency: "high",
          },
          body: encrypt(Buffer.from(JSON.stringify(payload)), device),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await res.body?.cancel();
        if (res.ok) return "sent";
        if (res.status === 404 || res.status === 410) return "gone";
        deps.log(`push: ${new URL(device.endpoint).origin} answered ${res.status}`);
        return "failed";
      } catch (error) {
        deps.log(`push: can't reach ${originOf(device.endpoint)}: ${(error as Error).message}`);
        return "failed";
      }
    },
  };
}

/** The VAPID key pair: a P-256 private key from HKDF over the App's secret (retrying the rare out-of-range value). */
function vapidKeys(appKey: string): { privateKey: KeyObject; publicKey: string } {
  const secret = Buffer.from(appKey, "hex");
  for (let attempt = 0; ; attempt++) {
    const d = Buffer.from(hkdfSync("sha256", secret, "fyi.ollinone.calendar", `vapid ${attempt}`, 32));
    const n = BigInt(`0x${d.toString("hex")}`);
    if (n === 0n || n >= P256_ORDER) continue;
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(d);
    const point = ecdh.getPublicKey();
    const privateKey = createPrivateKey({
      key: {
        kty: "EC",
        crv: "P-256",
        d: d.toString("base64url"),
        x: point.subarray(1, 33).toString("base64url"),
        y: point.subarray(33).toString("base64url"),
      },
      format: "jwk",
    });
    return { privateKey, publicKey: point.toString("base64url") };
  }
}

/** Encrypts a payload for one browser: RFC 8291 with RFC 8188's `aes128gcm`, one record. */
export function encrypt(
  plaintext: Buffer,
  device: Pick<PushTarget, "p256dh" | "auth">,
  fixed?: { salt: Buffer; serverPrivateKey: Buffer },
): Buffer {
  const browserKey = Buffer.from(device.p256dh, "base64url");
  const authSecret = Buffer.from(device.auth, "base64url");
  const server = createECDH("prime256v1");
  if (fixed) server.setPrivateKey(fixed.serverPrivateKey);
  else server.generateKeys();
  const serverKey = server.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);

  const shared = server.computeSecret(browserKey);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), browserKey, serverKey]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, authSecret, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // The last (only) record ends with the delimiter 0x02.
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = serverKey.length;
  return Buffer.concat([header, serverKey, body]);
}

/** Whether a subscription from a browser can be pushed to: an https endpoint, a P-256 key and a 16-byte secret. */
export function validTarget(target: PushTarget): boolean {
  let url: URL;
  try {
    url = new URL(target.endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || target.endpoint.length > 2000) return false;
  const key = base64url(target.p256dh);
  const auth = base64url(target.auth);
  if (!key || key.length !== 65 || key[0] !== 4 || !auth || auth.length !== 16) return false;
  try {
    // Throws unless the key is a point on the curve.
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    ecdh.computeSecret(key);
  } catch {
    return false;
  }
  return true;
}

function base64url(value: string): Buffer | null {
  return /^[A-Za-z0-9_-]+={0,2}$/.test(value) ? Buffer.from(value, "base64url") : null;
}

function b64(text: string): string {
  return Buffer.from(text).toString("base64url");
}

function originOf(endpoint: string): string {
  try {
    return new URL(endpoint).origin;
  } catch {
    return "a push service";
  }
}

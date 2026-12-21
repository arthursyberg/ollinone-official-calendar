import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

/**
 * The Notice endpoint: the Hub POSTs signed Notices here (today only
 * `user.deleted`). A 2xx confirms a Notice; anything else makes the Hub retry.
 *
 * Checks, in the order the OllinOne fixture App uses: size (413), Ed25519
 * signature over the exact raw body (401), JSON (400), `app` is us (400).
 * Types without a handler are confirmed (204) so new Notice types never
 * block the Hub.
 */
export interface Notice {
  id: string;
  type: string;
  app: string;
  subject: string;
  [field: string]: unknown;
}

export type NoticeHandler = (notice: Notice) => Promise<void>;

export interface NoticeOptions {
  /** `OLLINONE_NOTICE_KEY`: standard base64 of the raw 32-byte Ed25519 public key. */
  noticeKey: string;
  /** `OLLINONE_OIDC_CLIENT_ID`, which is the App id the Hub puts in `app`. */
  clientId: string;
  handlers?: Partial<Record<string, NoticeHandler>>;
  log: (message: string) => void;
}

const MAX_NOTICE_BYTES = 64 * 1024;
// DER prefix that turns a raw 32-byte Ed25519 key into an SPKI structure.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function noticeRoutes(options: NoticeOptions): Hono {
  const key = hubKey(options.noticeKey);
  if (!key) options.log("OLLINONE_NOTICE_KEY is not a 32-byte Ed25519 key; every Notice will be refused");

  const routes = new Hono();
  routes.post(
    "/",
    bodyLimit({ maxSize: MAX_NOTICE_BYTES, onError: (c) => c.text("too large", 413) }),
    async (c) => {
      const body = Buffer.from(await c.req.arrayBuffer());
      if (!key || !signedByHub(key, body, c.req.header("ollinone-signature"))) {
        return c.text("bad signature", 401);
      }

      let notice: Notice;
      try {
        notice = JSON.parse(body.toString("utf8"));
      } catch {
        return c.text("bad notice", 400);
      }
      if (typeof notice !== "object" || notice === null || notice.app !== options.clientId) {
        return c.text("not for this app", 400);
      }

      const handle = options.handlers?.[notice.type];
      if (handle) await handle(notice);
      return c.body(null, 204);
    },
  );
  return routes;
}

function hubKey(base64: string): KeyObject | null {
  const raw = Buffer.from(base64, "base64");
  if (raw.length !== 32) return null;
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

function signedByHub(key: KeyObject, body: Buffer, header: string | undefined): boolean {
  if (!header) return false;
  const signature = Buffer.from(header, "base64");
  if (signature.length !== 64) return false;
  return verify(null, body, key, signature);
}

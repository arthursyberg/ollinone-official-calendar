import { canonicalTimeZone } from "./time.ts";

/**
 * Everything Calendar reads from its environment. The Hub sets these
 * (see the App Package contract); they are read at start and never stored,
 * because the addresses change when the Hub moves to another domain.
 */
export interface Config {
  port: number;
  /** `https://calendar.<domain>`, no trailing slash. Every absolute URL is built from it. */
  appUrl: string;
  databaseUrl: string;
  oidc: {
    clientId: string;
    clientSecret: string;
    /** The public issuer, `https://hub.<domain>/oidc`. */
    issuer: string;
    /** Internal discovery document URL; its origin differs from the issuer's. */
    discoveryUrl: string;
  };
  /** Standard base64 of the Hub's raw 32-byte Ed25519 Notice key. */
  noticeKey: string;
  /**
   * The IANA zone new Users start in: the Admin's `DEFAULT_TIMEZONE`
   * setting, `UTC` when it's unset or not a zone the runtime knows.
   */
  defaultTimeZone: string;
  /**
   * `OLLINONE_SECRET_APP_KEY` (the manifest's `app-key` secret): 64 hex
   * digits the Hub keeps with the App's data, so it survives Uninstall and
   * reinstall. The Web Push (VAPID) key pair is derived from it
   * (`src/push.ts`).
   */
  appKey: string;
  /**
   * The Admin's mail server (the optional `SMTP_*` settings), to email
   * guests outside the Hub. Mail is on only when `SMTP_HOST` and
   * `SMTP_FROM` are both set; otherwise this is absent and every mail
   * feature is hidden.
   */
  smtp?: SmtpConfig;
  /**
   * Test builds only: treat the Hub's access tokens as running out after
   * this many seconds, so seam 2 (test/seam2) sees Restriction end a
   * session within a test. Baked into a test image at build time (Dockerfile
   * build arg `CALENDAR_TEST_ACCESS_TOKEN_SECONDS`); never a manifest setting.
   */
  testAccessTokenSeconds?: number;
}

export interface SmtpConfig {
  host: string;
  /** 587 unless set; 465 means TLS from the start (otherwise STARTTLS when offered). */
  port?: number;
  username?: string;
  password?: string;
  /** The From address, e.g. `Calendar <calendar@example.org>`. */
  from: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: Number(env.PORT ?? 8080),
    appUrl: (env.OLLINONE_APP_URL ?? "").replace(/\/+$/, ""),
    databaseUrl: env.OLLINONE_POSTGRES_MAIN_URL ?? "",
    oidc: {
      clientId: env.OLLINONE_OIDC_CLIENT_ID ?? "",
      clientSecret: env.OLLINONE_OIDC_CLIENT_SECRET ?? "",
      issuer: env.OLLINONE_OIDC_ISSUER ?? "",
      discoveryUrl: env.OLLINONE_OIDC_DISCOVERY_URL ?? "",
    },
    noticeKey: env.OLLINONE_NOTICE_KEY ?? "",
    defaultTimeZone: canonicalTimeZone(env.DEFAULT_TIMEZONE) ?? "UTC",
    smtp: smtpConfig(env),
    appKey: env.OLLINONE_SECRET_APP_KEY ?? "",
    testAccessTokenSeconds: positiveNumber(env.CALENDAR_TEST_ACCESS_TOKEN_SECONDS),
  };
}

function positiveNumber(value: string | undefined): number | undefined {
  const n = Number(value);
  return value && Number.isFinite(n) && n > 0 ? n : undefined;
}

function smtpConfig(env: NodeJS.ProcessEnv): SmtpConfig | undefined {
  const host = env.SMTP_HOST?.trim();
  const from = env.SMTP_FROM?.trim();
  if (!host || !from) return undefined;
  return {
    host,
    from,
    port: positiveNumber(env.SMTP_PORT),
    ...(env.SMTP_USERNAME ? { username: env.SMTP_USERNAME } : {}),
    ...(env.SMTP_PASSWORD ? { password: env.SMTP_PASSWORD } : {}),
  };
}

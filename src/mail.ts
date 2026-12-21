import { asc, eq, lte } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { createTransport } from "nodemailer";
import type { Clock } from "./clock.ts";
import type { SmtpConfig } from "./config.ts";
import { mailOutbox } from "./db/schema.ts";

/** One email to one address, plain text. */
export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

/**
 * Email (only to guests outside the Hub; only when the Admin set up SMTP).
 * Mail is queued in `mail_outbox` inside the caller's transaction, so it
 * goes out only if the change it tells of is committed, and a worker in
 * this process sends it. The worker claims rows with `FOR UPDATE SKIP
 * LOCKED`, so a second process would be safe; a failed send is retried
 * with backoff (by `Clock`), and dropped after `MAX_ATTEMPTS`.
 *
 * Kept small on purpose: when the general notification job queue (#16)
 * lands, this outbox can become one of its job kinds.
 */
export interface Mail {
  /** Whether mail is set up (`SMTP_HOST` and `SMTP_FROM`). Mail features are hidden otherwise. */
  enabled: boolean;
  /** Queues `mail` in `tx` (does nothing when mail is off). */
  enqueue(tx: NodePgDatabase, mail: OutgoingMail[]): Promise<void>;
  /** Starts the worker (nothing when mail is off); it stops when `signal` aborts. */
  start(signal?: AbortSignal): void;
}

const MAX_ATTEMPTS = 8;
const BATCH = 10;

export function createMail(
  db: NodePgDatabase,
  clock: Clock,
  smtp: SmtpConfig | undefined,
  options: { log: (message: string) => void; pollMs: number },
): Mail {
  const transport =
    smtp &&
    createTransport({
      host: smtp.host,
      port: smtp.port ?? 587,
      secure: smtp.port === 465,
      ...(smtp.username ? { auth: { user: smtp.username, pass: smtp.password ?? "" } } : {}),
    });

  /** Sends what is due; true if it found anything (so it looks again at once). */
  async function sendDue(): Promise<boolean> {
    if (!transport || !smtp) return false;
    return db.transaction(async (tx) => {
      const due = await tx
        .select()
        .from(mailOutbox)
        .where(lte(mailOutbox.nextAttemptAt, clock.now()))
        .orderBy(asc(mailOutbox.nextAttemptAt))
        .limit(BATCH)
        .for("update", { skipLocked: true });
      for (const mail of due) {
        try {
          await transport.sendMail({ from: smtp.from, to: mail.to, subject: mail.subject, text: mail.text });
          await tx.delete(mailOutbox).where(eq(mailOutbox.id, mail.id));
        } catch (error) {
          const attempts = mail.attempts + 1;
          options.log(`mail to an outside guest failed (attempt ${attempts}): ${(error as Error).message}`);
          if (attempts >= MAX_ATTEMPTS) await tx.delete(mailOutbox).where(eq(mailOutbox.id, mail.id));
          else
            await tx
              .update(mailOutbox)
              .set({ attempts, nextAttemptAt: new Date(clock.now().getTime() + 30_000 * 2 ** (attempts - 1)) })
              .where(eq(mailOutbox.id, mail.id));
        }
      }
      return due.length === BATCH;
    });
  }

  return {
    enabled: Boolean(transport),

    async enqueue(tx, mail) {
      if (!transport || mail.length === 0) return;
      const now = clock.now();
      await tx.insert(mailOutbox).values(mail.map((m) => ({ ...m, nextAttemptAt: now, createdAt: now })));
    },

    start(signal) {
      if (!transport) return;
      let timer: NodeJS.Timeout | undefined;
      const tick = async () => {
        let more = false;
        try {
          more = await sendDue();
        } catch (error) {
          // The database may be down or not yet migrated: try again later.
          options.log(`mail worker: ${(error as Error).message}`);
        }
        if (!signal?.aborted) timer = setTimeout(tick, more ? 0 : options.pollMs);
      };
      timer = setTimeout(tick, options.pollMs);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        transport.close();
      });
    },
  };
}

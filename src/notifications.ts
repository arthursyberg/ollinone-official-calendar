import { asc, desc, eq, lte, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { focusSilences } from "./away.ts";
import type { Clock } from "./clock.ts";
import { notificationJobs, pushDevices, reminderSweep, sessions } from "./db/schema.ts";
import type { HubSignIn } from "./hub-sign-in.ts";
import { wants } from "./notification-preferences.ts";
import type { Push } from "./push.ts";
import { dueReminders, reminderMessage } from "./reminders.ts";

/**
 * The notification worker, in the web server's process. Every tick it:
 *
 * 1. sweeps for reminders that came due since the last sweep and queues
 *    them as jobs (`notification_jobs`). The sweep's progress is one row
 *    (`reminder_sweep`), locked while sweeping, so with several processes
 *    only one sweeps at a time. After downtime, reminders up to
 *    `MAX_LATE_MS` late still go out; older ones are skipped.
 * 2. delivers due jobs, claimed with `FOR UPDATE SKIP LOCKED` (so a second
 *    process would take others): an in-page alert to the User's open
 *    browsers (NOTIFY `calendar_alerts`, passed on by `src/live.ts`) and a
 *    Web Push to each of their devices. Only to a User the Hub still
 *    accepts: someone with a session. A device the push service says is
 *    gone is forgotten.
 * 3. renews, in the background, the newest session of each User with
 *    devices whom the Hub hasn't vouched for in a day (under the session's
 *    row lock, like `Sessions.currentUser`). `invalid_grant` (a Restricted
 *    or deleted User) ends that session and removes all their devices, so
 *    their calendar stops appearing on lock screens.
 */
export interface NotificationWorkerDeps {
  db: NodePgDatabase;
  clock: Clock;
  push: Push;
  hub: HubSignIn;
  appUrl: string;
  log: (message: string) => void;
  intervalMs: number;
  /** The worker starts once this resolves (the database is migrated). */
  ready: Promise<void>;
  signal?: AbortSignal;
}

/** How late a reminder may still go out (after downtime). */
const MAX_LATE_MS = 15 * 60_000;
/** How long the Hub's word that it accepts a User lasts. */
const HUB_CHECK_MS = 24 * 60 * 60_000;
/** After the Hub couldn't answer, how long before asking again about that User. */
const RENEW_RETRY_MS = 60 * 60_000;
/** How long a push service keeps a reminder for an offline device. */
const PUSH_TTL_SECONDS = 60 * 60;
const BATCH = 20;
const MAX_ATTEMPTS = 3;

export function startNotificationWorker(deps: NotificationWorkerDeps): void {
  const { db, clock } = deps;
  const renewRetry = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopped = () => deps.signal?.aborted ?? false;
  deps.signal?.addEventListener("abort", () => clearTimeout(timer));

  async function tick() {
    for (const step of [sweep, deliver, renew]) {
      if (stopped()) return;
      try {
        await step();
      } catch (error) {
        if (!stopped()) deps.log(`notifications: ${step.name} failed: ${(error as Error).message}`);
      }
    }
  }

  function schedule() {
    if (stopped()) return;
    timer = setTimeout(() => void tick().finally(schedule), deps.intervalMs);
  }

  async function sweep() {
    await db.transaction(async (tx) => {
      const now = clock.now();
      // The first sweep ever looks back as far as any later one may.
      await tx
        .insert(reminderSweep)
        .values({ id: 1, sweptUntil: new Date(now.getTime() - MAX_LATE_MS) })
        .onConflictDoNothing();
      const [row] = await tx.select().from(reminderSweep).where(eq(reminderSweep.id, 1)).for("update", { skipLocked: true });
      if (!row) return;
      const from = new Date(Math.max(row.sweptUntil.getTime(), now.getTime() - MAX_LATE_MS));
      if (now <= from) return;
      const due = await dueReminders(tx, from, now);
      if (due.length > 0) {
        await tx
          .insert(notificationJobs)
          .values(due.map((d) => ({ sub: d.sub, key: d.key, dueAt: d.dueAt, payload: reminderMessage(d, deps.appUrl) })))
          .onConflictDoNothing();
      }
      await tx.update(reminderSweep).set({ sweptUntil: now }).where(eq(reminderSweep.id, 1));
    });
  }

  async function deliver() {
    for (;;) {
      const done = await db.transaction(async (tx) => {
        const now = clock.now();
        const jobs = await tx
          .select()
          .from(notificationJobs)
          .where(lte(notificationJobs.dueAt, now))
          .orderBy(asc(notificationJobs.dueAt))
          .limit(BATCH)
          .for("update", { skipLocked: true });
        for (const job of jobs) {
          try {
            await deliverOne(tx, job.sub, job.payload);
            await tx.delete(notificationJobs).where(eq(notificationJobs.id, job.id));
          } catch (error) {
            deps.log(`notifications: delivering failed: ${(error as Error).message}`);
            if (job.attempts + 1 >= MAX_ATTEMPTS) await tx.delete(notificationJobs).where(eq(notificationJobs.id, job.id));
            else {
              await tx
                .update(notificationJobs)
                .set({ attempts: job.attempts + 1, dueAt: new Date(now.getTime() + 60_000) })
                .where(eq(notificationJobs.id, job.id));
            }
          }
        }
        return jobs.length < BATCH;
      });
      if (done || stopped()) return;
    }
  }

  async function deliverOne(tx: NodePgDatabase, sub: string, payload: unknown) {
    // Only while the Hub still accepts the User: they hold a session (the
    // daily renewal ends it once the Hub refuses them).
    const [session] = await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.sub, sub)).limit(1);
    if (!session) return;
    const type = (payload as { type?: string }).type ?? "reminder";
    // Not a kind the User wants (src/notification-preferences.ts): dropped.
    if (!(await wants(tx, sub, type))) return;
    // In-page alerts are for reminders; an open page learns of invitation
    // changes from its live updates.
    if (type === "reminder") await tx.execute(sql`select pg_notify('calendar_alerts', ${JSON.stringify({ sub, alert: payload })})`);
    // Focus time (#21) that silences notifications holds back pushes (not in-page alerts).
    if (await focusSilences(tx, sub, clock.now())) return;
    const devices = await tx.select().from(pushDevices).where(eq(pushDevices.sub, sub));
    for (const device of devices) {
      const result = await deps.push.send(device, payload, PUSH_TTL_SECONDS);
      if (result === "gone") await tx.delete(pushDevices).where(eq(pushDevices.id, device.id));
      if (result === "sent") await tx.update(pushDevices).set({ lastUsedAt: clock.now() }).where(eq(pushDevices.id, device.id));
    }
  }

  async function renew() {
    const now = clock.now();
    const { rows } = await db.execute<{ sub: string }>(sql`
      select d.sub from push_devices d join sessions s on s.sub = d.sub
      group by d.sub having max(s.hub_checked_at) <= ${new Date(now.getTime() - HUB_CHECK_MS)}
      limit ${BATCH}`);
    for (const { sub } of rows) {
      if ((renewRetry.get(sub) ?? 0) > now.getTime()) continue;
      await db.transaction(async (tx) => {
        const [newest] = await tx
          .select()
          .from(sessions)
          .where(eq(sessions.sub, sub))
          .orderBy(desc(sessions.hubCheckedAt), desc(sessions.createdAt))
          .limit(1)
          .for("update", { skipLocked: true });
        if (!newest || newest.hubCheckedAt.getTime() > now.getTime() - HUB_CHECK_MS) return;
        const renewal = await deps.hub.renew(newest.refreshToken);
        if (renewal.outcome === "unavailable") {
          renewRetry.set(sub, now.getTime() + RENEW_RETRY_MS);
          return;
        }
        renewRetry.delete(sub);
        if (renewal.outcome === "refused") {
          await tx.delete(sessions).where(eq(sessions.id, newest.id));
          await tx.delete(pushDevices).where(eq(pushDevices.sub, sub));
          return;
        }
        await tx
          .update(sessions)
          .set({
            refreshToken: renewal.tokens.refreshToken,
            idToken: renewal.tokens.idToken ?? newest.idToken,
            accessExpiresAt: renewal.tokens.accessExpiresAt,
            hubCheckedAt: clock.now(),
          })
          .where(eq(sessions.id, newest.id));
      });
    }
  }

  void deps.ready.then(() => {
    if (!stopped()) schedule();
  });
}

// Phase 5 — Mailboxes worker (agent L, docs/06-phase5-contracts.md).
// process(): `file` copies a thread (.eml + attachments) into its Vault project; `sync` counts new inbox messages after
// a push notification. tick(): renews mail push (Gmail users.watch, Graph subscriptions), retries filings whose job
// never ran, and answers Teams events still pending (fallback for the channels queue).
import type { Job } from 'bullmq';
import pino from 'pino';
import { and, eq, getDb, lt, mailboxConnections, mailFilings, sql } from '@edura/db';
import type { MailJob } from '@edura/queue';
import { drainTeamsEvents, ensureMailWatch, fileMailThread, syncMailbox } from '@edura/ai';

const log = pino({ name: 'edura-mail', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function process(job: Job<MailJob>): Promise<void> {
  if (job.data.action === 'file') {
    if (!job.data.filingId) return;
    const r = await fileMailThread(job.data.filingId);
    log.info({ filingId: job.data.filingId, result: r }, 'mail filing');
    return;
  }
  if (job.data.action === 'sync') {
    await syncMailbox(job.data.connectionId);
    return;
  }
  throw new Error(`mail job not supported: ${job.name}`);
}

/** Filings still queued two minutes after they were created (Redis was down, or the worker restarted). */
export async function retryQueuedFilings(now: Date): Promise<number> {
  const rows = await getDb().select({ id: mailFilings.id }).from(mailFilings)
    .where(and(eq(mailFilings.status, 'queued'), lt(mailFilings.createdAt, new Date(now.getTime() - 2 * 60_000))))
    .orderBy(mailFilings.createdAt).limit(20);
  let n = 0;
  for (const r of rows) {
    try { if ((await fileMailThread(r.id)) !== 'skipped') n++; } catch (e) { log.warn({ filingId: r.id, err: errMsg(e) }, 'filing retry failed'); }
  }
  return n;
}

/** Mailboxes with push on: create or renew their watch (each call is a no-op until renewal is due). */
export async function renewMailWatches(now: Date): Promise<void> {
  const rows = await getDb().select({ id: mailboxConnections.id }).from(mailboxConnections)
    .where(and(eq(mailboxConnections.status, 'active'), sql`(${mailboxConnections.watch}->>'enabled')::boolean is true`)).limit(500);
  for (const r of rows) {
    try { await ensureMailWatch(r.id, { now }); } catch (e) { log.warn({ connectionId: r.id, err: errMsg(e) }, 'mail watch renewal failed'); }
  }
}

export async function tick(now: Date): Promise<void> {
  try { await drainTeamsEvents(now.getTime()); } catch (e) { log.warn({ err: errMsg(e) }, 'teams drain failed'); }
  await retryQueuedFilings(now);
  await renewMailWatches(now);
}

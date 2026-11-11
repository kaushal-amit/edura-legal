import type { Job } from 'bullmq';
import pino from 'pino';
import {
  and, contractFindings, contracts, contractVersions, desc, eq, getDb, inArray, isNotNull, lt, notify, obligations, sql,
} from '@edura/db';
import { channel, enqueueContract, publish, type ContractJob } from '@edura/queue';
import { finalizeContractReview, runContractObligations, runContractReview } from '@edura/ai';
import type { ContractStreamEvent } from '@edura/shared';

// Phase 2 — owned by the Contracts agent.
// process(): consumer for the 'contract' queue (registered in main.ts).
// tick(): called about once a minute by main.ts (under a Redis lock, so only one worker runs it).

const log = pino({ name: 'edura-worker:contracts', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function emitter(contractId: string) {
  return async (e: ContractStreamEvent) => {
    try {
      await publish(channel.contract(contractId), e as unknown as Record<string, unknown>);
    } catch (err) {
      log.warn({ contractId, err: errMsg(err) }, 'publish failed');
    }
  };
}

const notifyPublish = (uid: string, row: unknown) => publish(channel.notifications(uid), { type: 'notification', notification: row as Record<string, unknown> });

async function notifyReviewed(contractId: string): Promise<void> {
  const [c] = await getDb().select().from(contracts).where(eq(contracts.id, contractId));
  if (!c) return;
  const risk = typeof c.metadata?.riskLevel === 'string' ? ` Overall risk: ${c.metadata.riskLevel}.` : '';
  await notify({
    workspaceId: c.workspaceId, userIds: [c.ownerId], kind: 'contract.reviewed',
    title: `Review complete: ${c.title}`, body: `The playbook review has finished.${risk}`, link: `/contracts/${c.id}`,
  }, notifyPublish).catch((e) => log.warn({ contractId, err: errMsg(e) }, 'notify failed'));
}

export async function process(job: Job<ContractJob>): Promise<void> {
  const { contractId, action, findingIds } = job.data;
  const emit = emitter(contractId);
  try {
    if (action === 'review') {
      const out = await runContractReview(contractId, { findingIds, emit });
      log.info({ contractId, ...out }, 'contract review finished');
      if (out.summarized) await notifyReviewed(contractId);
    } else if (action === 'summary') {
      if (await finalizeContractReview(contractId, { emit })) await notifyReviewed(contractId);
    } else if (action === 'obligations') {
      const n = await runContractObligations(contractId, { emit });
      log.info({ contractId, obligations: n }, 'obligations extracted');
    }
  } catch (e) {
    const msg = errMsg(e);
    log.error({ contractId, action, err: msg }, 'contract job failed');
    if (action !== 'obligations') {
      await getDb().update(contracts).set({ status: 'failed', error: msg.slice(0, 2000), updatedAt: new Date() })
        .where(eq(contracts.id, contractId)).catch(() => undefined);
      await emit({ type: 'contract.status', contractId, status: 'failed', error: msg });
    } else {
      await emit({ type: 'contract.obligations', contractId, count: -1 });
    }
    throw e;
  }
}

const STUCK_MS = 15 * 60_000;
const REMINDER_DAYS = 7;

/**
 * 1. Recovers reviews whose worker died: findings stuck in `running` for 15 min go back to `pending`
 *    and the review is re-enqueued; reviews with every finding finished but no summary get a summary job.
 * 2. Reminds contract owners once about open obligations due within 7 days.
 */
export async function tick(now: Date): Promise<void> {
  const db = getDb();
  const stuckBefore = new Date(now.getTime() - STUCK_MS);
  const reviewing = await db.select({ id: contracts.id, updatedAt: contracts.updatedAt }).from(contracts)
    .where(and(eq(contracts.status, 'reviewing'), lt(contracts.updatedAt, new Date(now.getTime() - 2 * 60_000)))).limit(50);
  for (const c of reviewing) {
    const [v] = await db.select({ id: contractVersions.id }).from(contractVersions)
      .where(eq(contractVersions.contractId, c.id)).orderBy(desc(contractVersions.versionNumber)).limit(1);
    if (!v) continue;
    const rows = await db.select({ id: contractFindings.id, status: contractFindings.status, updatedAt: contractFindings.updatedAt })
      .from(contractFindings).where(and(eq(contractFindings.contractId, c.id), eq(contractFindings.versionId, v.id)));
    if (!rows.length) continue;
    const stale = rows.filter((r) => r.status === 'running' && r.updatedAt < stuckBefore).map((r) => r.id);
    const pendingStale = rows.some((r) => r.status === 'pending' && r.updatedAt < stuckBefore);
    if (stale.length) {
      await db.update(contractFindings).set({ status: 'pending', updatedAt: now }).where(inArray(contractFindings.id, stale));
    }
    if (stale.length || pendingStale) {
      await db.update(contracts).set({ updatedAt: now }).where(eq(contracts.id, c.id));
      await enqueueContract({ contractId: c.id, action: 'review' });
      log.info({ contractId: c.id, stale: stale.length }, 'contract review re-enqueued');
    } else if (rows.every((r) => !['pending', 'running'].includes(r.status))) {
      await db.update(contracts).set({ updatedAt: now }).where(eq(contracts.id, c.id));
      await enqueueContract({ contractId: c.id, action: 'summary' });
    }
  }

  // Obligation reminders (once per obligation).
  const horizon = new Date(now.getTime() + REMINDER_DAYS * 86_400_000).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  const due = await db.select({ o: obligations, c: { id: contracts.id, title: contracts.title, ownerId: contracts.ownerId } })
    .from(obligations).innerJoin(contracts, eq(contracts.id, obligations.contractId))
    .where(and(
      eq(obligations.status, 'open'), isNotNull(obligations.dueDate),
      sql`${obligations.dueDate} >= ${today} and ${obligations.dueDate} <= ${horizon}`,
      sql`coalesce(${obligations.metadata}->>'reminded', '') = ''`,
    )).limit(100);
  for (const { o, c } of due) {
    await notify({
      workspaceId: o.workspaceId, userIds: [c.ownerId], kind: 'contract.obligation_due',
      title: `Obligation due ${o.dueDate}: ${c.title}`,
      body: `${o.party ? `${o.party}: ` : ''}${o.description.replace(/\s?\[\[c:\d+\]\]/g, '')}`.slice(0, 500),
      link: `/contracts/${c.id}?tab=obligations`,
    }, notifyPublish).catch(() => undefined);
    await db.update(obligations).set({ metadata: { ...(o.metadata ?? {}), reminded: now.toISOString() } }).where(eq(obligations.id, o.id));
  }
}

import type { Job } from 'bullmq';
import pino from 'pino';
import { and, chronologies, chronologySources, eq, getDb, inArray, lt, notify, sql } from '@edura/db';
import { channel, enqueueChronology, publish, type ChronologyJob } from '@edura/queue';
import { runChronologyAnalysis, runChronologyExtraction } from '@edura/ai';
import type { ChronologyStreamEvent } from '@edura/shared';

// Phase 3 — Facts & Chronologies worker. Owned by the Facts & Chronologies agent (see docs/04-phase3-contracts.md).
// process(): consumer for the 'chronology' queue, registered in main.ts.
// tick(): about once a minute under a Redis lock (main.ts).

const log = pino({ name: 'edura-worker:chronology', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function emitter(chronologyId: string) {
  return async (e: ChronologyStreamEvent) => {
    try {
      await publish(channel.chronology(chronologyId), e as unknown as Record<string, unknown>);
    } catch (err) {
      log.warn({ chronologyId, err: errMsg(err) }, 'publish failed');
    }
  };
}

const notifyPublish = (uid: string, row: unknown) => publish(channel.notifications(uid), { type: 'notification', notification: row as Record<string, unknown> });

async function notifyReady(chronologyId: string, counts: { inconsistencies: number }): Promise<void> {
  const [c] = await getDb().select().from(chronologies).where(eq(chronologies.id, chronologyId));
  if (!c || c.status !== 'ready') return;
  await notify({
    workspaceId: c.workspaceId, userIds: [c.ownerId], kind: 'chronology.ready',
    title: `Chronology ready: ${c.name}`,
    body: counts.inconsistencies ? `${counts.inconsistencies} new inconsistenc${counts.inconsistencies === 1 ? 'y' : 'ies'} to review.` : 'Extraction and analysis have finished.',
    link: `/chronologies/${c.id}`,
  }, notifyPublish).catch((e) => log.warn({ chronologyId, err: errMsg(e) }, 'notify failed'));
}

export async function process(job: Job<ChronologyJob>): Promise<void> {
  const { chronologyId, action, fileIds } = job.data;
  const emit = emitter(chronologyId);
  try {
    if (action === 'extract') {
      const out = await runChronologyExtraction(chronologyId, { fileIds, emit });
      log.info({ chronologyId, ...out }, 'chronology extraction finished');
      if (out.analyze) await enqueueChronology({ chronologyId, action: 'analyze' });
    } else if (action === 'analyze') {
      const out = await runChronologyAnalysis(chronologyId, { emit });
      log.info({ chronologyId, ...out }, out.skipped ? 'chronology analysis already running' : 'chronology analysis finished');
      if (!out.skipped) await notifyReady(chronologyId, out);
    }
  } catch (e) {
    const msg = errMsg(e);
    log.error({ chronologyId, action, err: msg }, 'chronology job failed');
    await getDb().update(chronologies).set({ status: 'failed', error: msg.slice(0, 2000), updatedAt: new Date() })
      .where(eq(chronologies.id, chronologyId)).catch(() => undefined);
    await emit({ type: 'chronology.status', chronologyId, status: 'failed', error: msg });
    throw e;
  }
}

const STUCK_MS = 45 * 60_000;

/**
 * Recovers work whose worker died: sources stuck in `extracting` for 45 minutes go back to `pending` and
 * extraction is re-enqueued; chronologies stuck in `analyzing` for 45 minutes are re-analysed.
 */
export async function tick(now: Date): Promise<void> {
  const db = getDb();
  const before = new Date(now.getTime() - STUCK_MS);
  const stuck = await db.select({ id: chronologies.id, status: chronologies.status }).from(chronologies)
    .where(and(inArray(chronologies.status, ['extracting', 'analyzing']), lt(chronologies.updatedAt, before))).limit(50);
  for (const c of stuck) {
    if (c.status === 'extracting') {
      const reset = await db.update(chronologySources).set({ status: 'pending' })
        .where(and(eq(chronologySources.chronologyId, c.id), eq(chronologySources.status, 'extracting'))).returning({ fileId: chronologySources.fileId });
      const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(chronologySources)
        .where(and(eq(chronologySources.chronologyId, c.id), eq(chronologySources.status, 'pending')));
      await db.update(chronologies).set({ updatedAt: now }).where(eq(chronologies.id, c.id));
      if (Number(n)) await enqueueChronology({ chronologyId: c.id, action: 'extract' });
      else await enqueueChronology({ chronologyId: c.id, action: 'analyze' });
      log.info({ chronologyId: c.id, reset: reset.length }, 'chronology extraction re-enqueued');
    } else {
      await db.update(chronologies).set({ updatedAt: now }).where(eq(chronologies.id, c.id));
      await enqueueChronology({ chronologyId: c.id, action: 'analyze' });
      log.info({ chronologyId: c.id }, 'chronology analysis re-enqueued');
    }
  }
}

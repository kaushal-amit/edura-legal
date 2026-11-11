import type { Job } from 'bullmq';
import pino from 'pino';
import { and, citeChecks, inArray, lt, getDb } from '@edura/db';
import { channel, publish, type CiteCheckJob } from '@edura/queue';
import { failCiteCheck, runCiteCheck } from '@edura/ai';
import type { CiteCheckStreamEvent } from '@edura/shared';

// Phase 4 — Cite check worker. Owned by the Research & citator agent (see docs/05-phase4-contracts.md).
// process(): consumer for the 'citecheck' queue. tick(): about once a minute under a Redis lock (main.ts).

const log = pino({ name: 'edura-worker:citecheck', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function emitter(checkId: string) {
  return async (e: CiteCheckStreamEvent) => {
    try {
      await publish(channel.citecheck(checkId), e as unknown as Record<string, unknown>);
    } catch (err) {
      log.warn({ checkId, err: errMsg(err) }, 'publish failed');
    }
  };
}

export async function process(job: Job<CiteCheckJob>): Promise<void> {
  const { checkId } = job.data;
  const emit = emitter(checkId);
  try {
    const out = await runCiteCheck(checkId, { emit });
    log.info({ checkId, citations: out.results.length }, 'cite check finished');
  } catch (e) {
    const msg = errMsg(e);
    log.error({ checkId, err: msg }, 'cite check failed');
    await failCiteCheck(checkId, msg, emit);
    throw e;
  }
}

const STUCK_MS = 30 * 60_000;

/** Checks stuck in queued / running for 30 minutes (worker died; one attempt) are marked failed. */
export async function tick(now: Date): Promise<void> {
  const before = new Date(now.getTime() - STUCK_MS);
  const stuck = await getDb().select({ id: citeChecks.id }).from(citeChecks)
    .where(and(inArray(citeChecks.status, ['queued', 'running']), lt(citeChecks.updatedAt, before))).limit(50);
  for (const c of stuck) {
    await failCiteCheck(c.id, 'The cite check stopped unexpectedly. Run it again.', emitter(c.id));
    log.info({ checkId: c.id }, 'stuck cite check marked failed');
  }
}

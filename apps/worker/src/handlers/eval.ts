import type { Job } from 'bullmq';
import pino from 'pino';
import { channel, publish, type EvalJob } from '@edura/queue';
import { pollEvalBatches, pollEvalBatch, runEvalRun } from '@edura/ai';
import type { EvalStreamEvent } from '@edura/shared';

// Phase 5 — Quality & evals worker. Owned by the Quality agent (see docs/06-phase5-contracts.md).
// process(): consumer for the 'eval' queue ('run' starts a queued run; 'batch_poll' collects a finished batch).
// tick(): about once a minute under a Redis lock. It collects batch runs that have ended and fails stalled runs.

const log = pino({ name: 'edura-worker:eval', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Publishes each progress event to the run's channel (every event carries its runId). */
async function emit(e: EvalStreamEvent): Promise<void> {
  try {
    await publish(channel.evalRun(e.runId), e as unknown as Record<string, unknown>);
  } catch (err) {
    log.warn({ runId: e.runId, err: errMsg(err) }, 'publish failed');
  }
}

export async function process(job: Job<EvalJob>): Promise<void> {
  const { runId, action } = job.data;
  if (action === 'run') {
    // The runner records failures on the run row itself, so a failed run is not retried by BullMQ.
    await runEvalRun(runId, { emit });
    log.info({ runId }, 'eval run handled');
    return;
  }
  if (action === 'batch_poll') {
    await pollEvalBatch(runId, { emit });
    return;
  }
  log.warn({ runId, action }, 'unknown eval action');
}

export async function tick(now: Date): Promise<void> {
  const polled = await pollEvalBatches({ emit, now });
  if (polled) log.info({ polled }, 'eval batch runs checked');
}

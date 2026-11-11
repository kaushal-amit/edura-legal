import type { Job } from 'bullmq';
import pino from 'pino';
import { and, eq, getDb, inArray, lt, notify, researchRuns } from '@edura/db';
import { channel, publish, type ResearchJob } from '@edura/queue';
import { executeResearchRun, failResearchRun, planResearchRun, researchMeta } from '@edura/ai';
import type { ResearchStreamEvent } from '@edura/shared';

// Phase 4 — Research worker. Owned by the Research & citator agent (see docs/05-phase4-contracts.md).
// process(): consumer for the 'research' queue ('plan' drafts the plan; 'run' executes an approved plan).
// tick(): about once a minute under a Redis lock (main.ts): fails runs whose worker died.

const log = pino({ name: 'edura-worker:research', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function emitter(runId: string) {
  return async (e: ResearchStreamEvent) => {
    try {
      await publish(channel.research(runId), e as unknown as Record<string, unknown>);
    } catch (err) {
      log.warn({ runId, err: errMsg(err) }, 'publish failed');
    }
  };
}

const notifyPublish = (uid: string, row: unknown) => publish(channel.notifications(uid), { type: 'notification', notification: row as Record<string, unknown> });

async function notifyUser(runId: string, kind: 'research.plan' | 'research.done'): Promise<void> {
  const [r] = await getDb().select().from(researchRuns).where(eq(researchRuns.id, runId));
  if (!r) return;
  const title = researchMeta(r).title || r.question.slice(0, 80);
  await notify({
    workspaceId: r.workspaceId, userIds: [r.userId], kind,
    title: kind === 'research.plan' ? `Research plan ready: ${title}` : `Research report ready: ${title}`,
    body: kind === 'research.plan' ? 'Review and approve the plan to start the research.' : `${(r.citations ?? []).length} citations.`,
    link: `/research/${r.id}`,
  }, notifyPublish).catch((e) => log.warn({ runId, err: errMsg(e) }, 'notify failed'));
}

export async function process(job: Job<ResearchJob>): Promise<void> {
  const { runId, action } = job.data;
  const emit = emitter(runId);
  try {
    if (action === 'plan') {
      const out = await planResearchRun(runId, { emit });
      log.info({ runId, ...out }, 'research plan finished');
      if (!out.skipped) await notifyUser(runId, 'research.plan');
    } else if (action === 'run') {
      const out = await executeResearchRun(runId, { emit });
      log.info({ runId, ...out }, 'research run finished');
      if (!out.skipped && !out.cancelled) await notifyUser(runId, 'research.done');
    }
  } catch (e) {
    const msg = errMsg(e);
    log.error({ runId, action, err: msg }, 'research job failed');
    await failResearchRun(runId, msg, emit);
    throw e;
  }
}

const STUCK_MS = 45 * 60_000;

/** Runs stuck in planning / running for 45 minutes (worker died; jobs have one attempt) are marked failed. */
export async function tick(now: Date): Promise<void> {
  const before = new Date(now.getTime() - STUCK_MS);
  const stuck = await getDb().select({ id: researchRuns.id }).from(researchRuns)
    .where(and(inArray(researchRuns.status, ['planning', 'running']), lt(researchRuns.updatedAt, before))).limit(50);
  for (const r of stuck) {
    await failResearchRun(r.id, 'The research job stopped unexpectedly. Plan it again to retry.', emitter(r.id));
    log.info({ runId: r.id }, 'stuck research run marked failed');
  }
}

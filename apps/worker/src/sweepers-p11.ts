// Phase 11 — J: job reliability sweepers.
//  - F6: grid cells left `running` by a job that died (worker restart, OOM, stalled job) go back to `pending` and
//    their grid is queued again.
//  - F15: agent runs whose job failed for good (handler error, or BullMQ gave up on a stalled job) end as `failed`
//    with a clear error, and runs stuck in `planning` / `running` with no live job are failed by a sweeper.
import { Queue, type Job } from 'bullmq';
import { agentRuns, and, eq, getDb, inArray, lt, notInArray } from '@edura/db';
import { QUEUES, channel, enqueueGrid, publish, queuePrefix, redisConnection, type AgentJob, type GridJob } from '@edura/queue';
import { recoverStaleGridCells } from '@edura/ai';
import { GRID_CELL_STALE_MS } from '@edura/shared';

/** An agent run in `planning` / `running` that has not progressed for this long, with no live job, has died. */
export const AGENT_RUN_STALE_MS = Number(process.env.AGENT_RUN_STALE_MS ?? 30 * 60_000);
const gridStaleMs = () => Number(process.env.GRID_CELL_STALE_MS ?? GRID_CELL_STALE_MS);

const ACTIVE_STATES = ['planning', 'running'] as const;
export const AGENT_JOB_LOST_MESSAGE = 'The run stopped unexpectedly: the worker processing it failed or restarted. Please start it again.';

let queues: { grid: Queue; agent: Queue } | null = null;
function q() {
  queues ??= {
    grid: new Queue(QUEUES.grid, { connection: redisConnection(), prefix: queuePrefix() }),
    agent: new Queue(QUEUES.agent, { connection: redisConnection(), prefix: queuePrefix() }),
  };
  return queues;
}

/** Ids from the data of the queue's jobs that are being processed or waiting to be (a live job owns them). */
async function liveIds<T>(queue: Queue, pick: (d: T) => string | undefined): Promise<string[]> {
  const jobs = await queue.getJobs(['active', 'waiting', 'delayed', 'prioritized', 'waiting-children'], 0, 5000);
  return [...new Set(jobs.map((j) => (j ? pick(j.data as T) : undefined)).filter((x): x is string => !!x))];
}

/** F6: recovers stale `running` cells of grids no live job is working on, and queues a run for each such grid. */
export async function sweepGrids(now = new Date()): Promise<{ grids: number; cells: number }> {
  const busy = await liveIds<GridJob>(q().grid, (d) => d.gridId);
  const r = await recoverStaleGridCells(gridStaleMs(), { now, skipGridIds: busy });
  for (const gridId of r.gridIds) await enqueueGrid({ gridId });
  return { grids: r.gridIds.length, cells: r.cells };
}

/** Marks a run failed unless it already finished or is waiting on the user. Returns true when it changed it. */
export async function failAgentRun(runId: string, message: string): Promise<boolean> {
  const rows = await getDb().update(agentRuns).set({ status: 'failed', error: message.slice(0, 2000), updatedAt: new Date() })
    .where(and(eq(agentRuns.id, runId), inArray(agentRuns.status, [...ACTIVE_STATES]))).returning({ id: agentRuns.id });
  if (!rows.length) return false;
  const ch = channel.agent(runId);
  await publish(ch, { type: 'error', message }).catch(() => undefined);
  await publish(ch, { type: 'agent.status', runId, status: 'failed' }).catch(() => undefined);
  return true;
}

/**
 * F15: the agent worker's `failed` event. A job that will not be retried (attempts used up, or BullMQ failed it for
 * stalling too often — then the handler never ran its own catch) ends its run as `failed`.
 */
export async function onAgentJobFailed(job: Job<AgentJob> | undefined, err: Error): Promise<boolean> {
  if (!job?.data?.runId) return false;
  const state = await job.getState().catch(() => 'failed');
  if (state !== 'failed') return false; // will be retried
  const stalled = /stalled/i.test(err.message);
  return failAgentRun(job.data.runId, stalled ? AGENT_JOB_LOST_MESSAGE : (err.message || AGENT_JOB_LOST_MESSAGE));
}

/** F15: runs stuck in `planning` / `running` for AGENT_RUN_STALE_MS with no live job are failed. */
export async function sweepAgentRuns(now = new Date(), staleMs = AGENT_RUN_STALE_MS): Promise<number> {
  const busy = await liveIds<AgentJob>(q().agent, (d) => d.runId);
  const cutoff = new Date(now.getTime() - staleMs);
  const stuck = await getDb().select({ id: agentRuns.id }).from(agentRuns)
    .where(and(inArray(agentRuns.status, [...ACTIVE_STATES]), lt(agentRuns.updatedAt, cutoff),
      busy.length ? notInArray(agentRuns.id, busy) : undefined))
    .limit(500);
  let n = 0;
  for (const r of stuck) if (await failAgentRun(r.id, AGENT_JOB_LOST_MESSAGE)) n++;
  return n;
}

export async function closeSweeperQueues(): Promise<void> {
  if (!queues) return;
  await Promise.all([queues.grid.close(), queues.agent.close()]).catch(() => undefined);
  queues = null;
}

import { Queue, type JobsOptions } from 'bullmq';
import IORedis, { type Redis } from 'ioredis';
import type { StreamEvent } from '@edura/shared';
import { loadEnv } from '@edura/db';

/** Queue names and job payloads (worker = consumer, api = producer). */
export const QUEUES = { ingest: 'ingest', grid: 'grid', agent: 'agent' } as const;
export interface IngestJob { fileId: string }
/** Run the given cells (or all pending cells of the grid when cellIds is omitted). */
export interface GridJob { gridId: string; cellIds?: string[] }
export interface AgentJob { runId: string; action: 'plan' | 'execute' | 'resume' }

let conn: Redis | null = null;
function redisUrl(): string {
  loadEnv();
  return process.env.REDIS_URL ?? 'redis://localhost:6379';
}
export function redisConnection(): Redis {
  if (!conn) conn = new IORedis(redisUrl(), { maxRetriesPerRequest: null });
  return conn;
}
/** A fresh connection (required for SUBSCRIBE mode). Caller must disconnect() it. */
export function newRedis(): Redis {
  return new IORedis(redisUrl(), { maxRetriesPerRequest: null });
}

const queues = new Map<string, Queue>();
function q(name: string): Queue {
  let qu = queues.get(name);
  if (!qu) {
    qu = new Queue(name, { connection: redisConnection() });
    queues.set(name, qu);
  }
  return qu;
}
const defaults: JobsOptions = {
  removeOnComplete: 1000, removeOnFail: 5000, attempts: 2, backoff: { type: 'exponential', delay: 2000 },
};

export const enqueueIngest = (job: IngestJob) => q(QUEUES.ingest).add('ingest', job, defaults);
export const enqueueGrid = (job: GridJob) => q(QUEUES.grid).add('grid', job, { ...defaults, attempts: 1 });
export const enqueueAgent = (job: AgentJob) => q(QUEUES.agent).add(job.action, job, { ...defaults, attempts: 1 });

/** Pub/sub channels for live progress. */
export const channel = {
  grid: (gridId: string) => 'edura:events:grid:' + gridId,
  agent: (runId: string) => 'edura:events:agent:' + runId,
  /** file status changes: payload { type: 'file.status', fileId, status, error? } */
  files: (projectId: string) => 'edura:events:files:' + projectId,
};

export async function publish(ch: string, event: StreamEvent | Record<string, unknown>): Promise<void> {
  await redisConnection().publish(ch, JSON.stringify(event));
}

/** Subscribe to a channel; returns an unsubscribe function. */
export async function subscribe(ch: string, onEvent: (e: StreamEvent) => void): Promise<() => Promise<void>> {
  const sub = newRedis();
  await sub.subscribe(ch);
  sub.on('message', (_c, msg) => {
    try { onEvent(JSON.parse(msg)); } catch { /* ignore malformed */ }
  });
  return async () => {
    await sub.unsubscribe(ch).catch(() => undefined);
    sub.disconnect();
  };
}

/** Set by the API when the user cancels a run; checked by the agent executor between steps. */
export const cancelKey = (runId: string) => 'edura:agent:cancel:' + runId;

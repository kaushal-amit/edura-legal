import { Queue, type JobsOptions } from 'bullmq';
import IORedis, { type Redis } from 'ioredis';
import type { StreamEvent } from '@edura/shared';
import { domainEvents, getDb, loadEnv } from '@edura/db';

/** Queue names and job payloads (worker = consumer, api = producer). */
export const QUEUES = { ingest: 'ingest', grid: 'grid', agent: 'agent', contract: 'contract', watch: 'watch', chronology: 'chronology', intake: 'intake',
  research: 'research', citecheck: 'citecheck', precedent: 'precedent', dms: 'dms', channels: 'channels',
  graph: 'graph', eval: 'eval', siem: 'siem', mail: 'mail',
  webhooks: 'webhooks', reembed: 'reembed', exports: 'exports',
} as const;
export interface IngestJob { fileId: string }
/** Run the given cells (or all pending cells of the grid when cellIds is omitted). */
export interface GridJob { gridId: string; cellIds?: string[] }
export interface AgentJob { runId: string; action: 'plan' | 'execute' | 'resume' }
/** Phase 2 — Contracts agent. `findingIds` re-runs just those findings. */
export interface ContractJob { contractId: string; action: 'review' | 'obligations' | 'summary'; findingIds?: string[] }
/** Phase 2 — Watch agent. */
export interface WatchJob { action: 'fetch' | 'score' | 'digest' | 'gap'; feedId?: string; profileId?: string; /** Phase 8 - H: gap analysis of one match. */ matchId?: string }
/** Phase 3 — Facts & Chronologies. `extract` reads the given files (or all pending ones); `analyze` links entities and flags inconsistencies. */
export interface ChronologyJob { chronologyId: string; action: 'extract' | 'analyze'; fileIds?: string[] }
/** Phase 3 — Intake. `triage` classifies, routes and asks for missing details; `run` executes the routed agent. */
export interface IntakeJob { requestId: string; action: 'triage' | 'run' }
/** Phase 4 — Research: `plan` drafts the research plan; `run` executes an approved plan and writes the report. */
export interface ResearchJob { runId: string; action: 'plan' | 'run' }
/** Phase 4 — Citator: run a cite check. */
export interface CiteCheckJob { checkId: string }
/** Phase 4 — Precedent bank: `extract` positions from an executed contract; `recommend` playbook changes for a workspace. */
export interface PrecedentJob { action: 'extract' | 'recommend'; contractId?: string; workspaceId?: string }
/** Phase 4 — DMS: sync one folder into its Vault project. */
export interface DmsJob { syncId: string }
/** Phase 4 — Channels: `deliver` an outbound message; `inbound` processes a stored inbound event. */
export interface ChannelsJob { action: 'deliver' | 'inbound'; messageId?: string; eventId?: string }
/** Phase 5 — Knowledge graph: `ingest` one source object into the graph; `refresh` a public node (e.g. EU act relations). */
export interface GraphJob { action: 'ingest' | 'refresh'; workspaceId?: string; source?: string; sourceId?: string; nodeId?: string }
/** Phase 5 — Evals: `run` executes an eval run; `batch_poll` checks a Message Batches job. */
/** Phase 11 — B5: `simulation` runs a queued agent simulation (runId = simulation_runs.id). */
export interface EvalJob { action: 'run' | 'batch_poll' | 'simulation'; runId: string }
/** Phase 5 — SIEM: ship new audit events to one destination. */
export interface SiemJob { destinationId: string }
/** Phase 5 — Mailboxes: `sync` a mailbox's recent threads; `file` a thread into a matter or project. */
export interface MailJob { action: 'sync' | 'file'; connectionId: string; filingId?: string }
/**
 * Phase 6 — Webhooks: `fanout` creates one delivery per matching endpoint for a domain event; `deliver` sends one
 * delivery (retries are scheduled by the handler with nextAttemptAt, not by BullMQ attempts).
 */
export interface WebhooksJob { action: 'fanout' | 'deliver'; eventId?: string; deliveryId?: string }
/** Phase 6 — Multilingual: re-embed one file's chunks, or every file of a workspace, with `model`. */
export interface ReembedJob { action: 'file' | 'workspace'; workspaceId: string; fileId?: string; model: string }
/** Phase 7 — background exports: an admin CSV export (`admin_exports` row) or a large review-grid export (`grid_exports` row). */
export interface ExportsJob { kind: 'admin' | 'grid'; exportId: string }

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

/**
 * BullMQ key prefix (default 'bull'). Tests set EDURA_QUEUE_PREFIX (see each package's vitest config) so the jobs
 * they enqueue are never picked up by a dev worker running against the same Redis.
 */
export function queuePrefix(): string {
  loadEnv();
  return process.env.EDURA_QUEUE_PREFIX?.trim() || 'bull';
}

const queues = new Map<string, Queue>();
function q(name: string): Queue {
  let qu = queues.get(name);
  if (!qu) {
    qu = new Queue(name, { connection: redisConnection(), prefix: queuePrefix() });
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
export const enqueueContract = (job: ContractJob) => q(QUEUES.contract).add(job.action, job, { ...defaults, attempts: 1 });
export const enqueueWatch = (job: WatchJob) => q(QUEUES.watch).add(job.action, job, defaults);
export const enqueueChronology = (job: ChronologyJob) => q(QUEUES.chronology).add(job.action, job, { ...defaults, attempts: 1 });
export const enqueueIntake = (job: IntakeJob) => q(QUEUES.intake).add(job.action, job, { ...defaults, attempts: 1 });
export const enqueueResearch = (job: ResearchJob) => q(QUEUES.research).add(job.action, job, { ...defaults, attempts: 1 });
export const enqueueCiteCheck = (job: CiteCheckJob) => q(QUEUES.citecheck).add('check', job, { ...defaults, attempts: 1 });
export const enqueuePrecedent = (job: PrecedentJob) => q(QUEUES.precedent).add(job.action, job, { ...defaults, attempts: 1 });
export const enqueueDms = (job: DmsJob) => q(QUEUES.dms).add('sync', job, { ...defaults, attempts: 2 });
export const enqueueChannels = (job: ChannelsJob) => q(QUEUES.channels).add(job.action, job, defaults);
export const enqueueGraph = (job: GraphJob) => q(QUEUES.graph).add(job.action, job, defaults);
export const enqueueEval = (job: EvalJob) => q(QUEUES.eval).add(job.action, job, { ...defaults, attempts: 1 });
export const enqueueSiem = (job: SiemJob) => q(QUEUES.siem).add('ship', job, defaults);
export const enqueueMail = (job: MailJob) => q(QUEUES.mail).add(job.action, job, defaults);
export const enqueueWebhooks = (job: WebhooksJob, opts: { delayMs?: number } = {}) =>
  q(QUEUES.webhooks).add(job.action, job, { ...defaults, attempts: 1, ...(opts.delayMs ? { delay: opts.delayMs } : {}) });
export const enqueueReembed = (job: ReembedJob) => q(QUEUES.reembed).add(job.action, job, { ...defaults, attempts: 2 });
export const enqueueExports = (job: ExportsJob) => q(QUEUES.exports).add(job.kind, job, { ...defaults, attempts: 3, backoff: { type: 'exponential', delay: 5000 } });

/**
 * Phase 6 — records a domain event (what webhooks and `/api/v1/events` expose) and queues its webhook fan-out.
 * Best effort: it never throws, so a failure here can never break the feature that emitted it. Call it after the
 * state change is persisted. `data` must be a small public summary (ids, status, titles) — never document text.
 */
export async function emitDomainEvent(
  workspaceId: string, type: string, resource: { type: string; id: string }, data: Record<string, unknown> = {},
): Promise<string | null> {
  try {
    const [row] = await getDb().insert(domainEvents)
      .values({ workspaceId, type, resourceType: resource.type, resourceId: resource.id, data })
      .returning({ id: domainEvents.id });
    if (!row) return null;
    await enqueueWebhooks({ action: 'fanout', eventId: row.id });
    return row.id;
  } catch (err) {
    console.warn(`[events] ${type} not recorded:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** Pub/sub channels for live progress. */
export const channel = {
  grid: (gridId: string) => 'edura:events:grid:' + gridId,
  agent: (runId: string) => 'edura:events:agent:' + runId,
  /** file status changes: payload { type: 'file.status', fileId, status, error? } */
  files: (projectId: string) => 'edura:events:files:' + projectId,
  /** Phase 2: contract review progress, payload { type: 'contract.finding' | 'contract.status', ... } */
  contract: (contractId: string) => 'edura:events:contract:' + contractId,
  /** Phase 2: per-user notifications, payload { type: 'notification', notification } */
  notifications: (userId: string) => 'edura:events:notifications:' + userId,
  /** Phase 3: chronology extraction progress, payload { type: 'chronology.status' | 'chronology.fact' | 'chronology.progress', ... } */
  chronology: (chronologyId: string) => 'edura:events:chronology:' + chronologyId,
  /** Phase 3: intake queue changes for a workspace, payload { type: 'intake.request', requestId, status } */
  intake: (workspaceId: string) => 'edura:events:intake:' + workspaceId,
  /** Phase 4: research run progress, payload { type: 'research.status' | 'research.step' | 'research.delta', ... } */
  research: (runId: string) => 'edura:events:research:' + runId,
  /** Phase 4: cite check progress, payload { type: 'citecheck.progress' | 'citecheck.result' | 'citecheck.status', ... } */
  citecheck: (checkId: string) => 'edura:events:citecheck:' + checkId,
  /** Phase 5: eval run progress, payload { type: 'eval.progress' | 'eval.result' | 'eval.status', ... } */
  evalRun: (runId: string) => 'edura:events:eval:' + runId,
};

/** A Redis lock for periodic work across workers. Returns true if this caller got it. */
export async function tryLock(key: string, ttlSeconds: number): Promise<boolean> {
  const got = await redisConnection().set('edura:lock:' + key, String(process.pid), 'EX', ttlSeconds, 'NX');
  return got === 'OK';
}

export async function publish(ch: string, event: StreamEvent | Record<string, unknown>): Promise<void> {
  await redisConnection().publish(ch, JSON.stringify(event));
}

// Phase 11 — S1 (F14): one SUBSCRIBE-mode connection per process, fanned out in memory. Every SSE client used to
// open its own Redis connection, so many open tabs could exhaust Redis `maxclients`.
let sharedSub: Redis | null = null;
const listeners = new Map<string, Set<(e: StreamEvent) => void>>();
/** Channels whose SUBSCRIBE is in flight or done (resolves once Redis acknowledged it). */
const subscribed = new Map<string, Promise<unknown>>();

function subscriber(): Redis {
  if (sharedSub) return sharedSub;
  const sub = newRedis();
  sub.on('message', (ch: string, msg: string) => {
    const set = listeners.get(ch);
    if (!set?.size) return;
    let event: StreamEvent;
    try { event = JSON.parse(msg); } catch { return; /* ignore malformed */ }
    for (const fn of [...set]) {
      try { fn(event); } catch { /* one listener's failure never affects the others */ }
    }
  });
  sub.on('error', () => undefined); // ioredis reconnects and re-subscribes by itself
  sharedSub = sub;
  return sub;
}

/** Number of channel listeners in this process (tests). */
export function subscriberStats(): { connections: number; channels: number; listeners: number } {
  let n = 0;
  for (const s of listeners.values()) n += s.size;
  return { connections: sharedSub ? 1 : 0, channels: listeners.size, listeners: n };
}

/** Subscribe to a channel; returns an unsubscribe function. Shares one Redis connection per process. */
export async function subscribe(ch: string, onEvent: (e: StreamEvent) => void): Promise<() => Promise<void>> {
  const sub = subscriber();
  let set = listeners.get(ch);
  if (!set) { set = new Set(); listeners.set(ch, set); }
  set.add(onEvent);
  let pending = subscribed.get(ch);
  if (!pending) {
    pending = sub.subscribe(ch);
    subscribed.set(ch, pending);
  }
  const remove = async (): Promise<void> => {
    const s = listeners.get(ch);
    if (!s || !s.delete(onEvent)) return;
    if (s.size === 0) {
      listeners.delete(ch);
      subscribed.delete(ch);
      await sub.unsubscribe(ch).catch(() => undefined);
    }
  };
  try {
    await pending;
  } catch (err) {
    subscribed.delete(ch);
    await remove();
    throw err;
  }
  return remove;
}

/** Set by the API when the user cancels a run; checked by the agent executor between steps. */
export const cancelKey = (runId: string) => 'edura:agent:cancel:' + runId;

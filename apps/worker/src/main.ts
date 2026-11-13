import { Worker, type Job } from 'bullmq';
import pino from 'pino';
import {
  agentRuns, and, closeDb, eq, files, getDb, loadEnv, lt, threads, workspaces,
} from '@edura/db';
import {
  QUEUES, channel, emitDomainEvent, publish, queuePrefix, redisConnection, tryLock, type AgentJob, type ChannelsJob, type ChronologyJob, type CiteCheckJob, type ContractJob, type DmsJob, type GridJob, type IntakeJob, type PrecedentJob,
  type ResearchJob, type GraphJob, type EvalJob, type SiemJob, type MailJob, type WebhooksJob, type ReembedJob, type ExportsJob, type IngestJob, type WatchJob,
} from '@edura/queue';
// Phase 2 handlers (one file per module, owned by that module's agent).
import * as contractsHandler from './handlers/contracts.js';
import * as mattersHandler from './handlers/matters.js';
import * as schedulesHandler from './handlers/schedules.js';
import * as watchHandler from './handlers/watch.js';
import * as chronologyHandler from './handlers/chronology.js';
import * as intakeHandler from './handlers/intake.js';
import * as researchHandler from './handlers/research.js';
import * as citecheckHandler from './handlers/citecheck.js';
import * as precedentHandler from './handlers/precedent.js';
import * as dmsHandler from './handlers/dms.js';
import * as channelsHandler from './handlers/channels.js';
import * as graphHandler from './handlers/graph.js';
import * as evalHandler from './handlers/eval.js';
import * as siemHandler from './handlers/siem.js';
import * as mailHandler from './handlers/mail.js';
import { traceMixin } from '@edura/observability';
import { startHealthServer } from './health.js';
// Phase 6 handlers.
import * as webhooksHandler from './handlers/webhooks.js';
import * as reembedHandler from './handlers/reembed.js';
import * as exportsHandler from './handlers/exports.js'; // Phase 7
import * as billingHandler from './handlers/billing.js'; // Phase 11 — B1
import { recordStatusSample } from './status-sample.js'; // Phase 11 — B4
import { sweepWorkspace } from './retention.js';
import { vaultGovernanceSweep } from './vault-p7.js'; // Phase 7 — C
import { closeSweeperQueues, onAgentJobFailed, sweepAgentRuns, sweepGrids } from './sweepers-p11.js'; // Phase 11 — J
import { deleteFile, ingestFile } from '@edura/retrieval';
import { executeAgentRun, planAgentRun, registerIngestVision, registerSecurityHooks, runGridJob, summarizeFile } from '@edura/ai';
import { assertModelConfigured, currentLlmProviderLabel } from '@edura/ai'; // Phase 8 — S
import { runWeeklyInsightQuestions } from '@edura/ai'; // Phase 11 — B3
import { tickAdoption } from './adoption-p13.js'; // Phase 13 — V
import type { AgentRunStatus, FileStatus, StreamEvent } from '@edura/shared';

loadEnv();
// Phase 8 — S (Q2): production without a model key refuses to start unless EDURA_ALLOW_MOCK_LLM=true.
// LLM_PROVIDER=bedrock needs no Anthropic key, but refuses to start without an AWS region (or runtime model ids).
assertModelConfigured();
console.log(`[worker] model provider: ${currentLlmProviderLabel()}`);
// Same security hooks as the API: customer-managed keys must resolve here too, or ingestion fails closed.
registerSecurityHooks();
// Phase 8 — I: vision descriptions of images and charts at ingest.
registerIngestVision();

const log = pino({
  name: 'edura-worker',
  // Phase 6: trace_id / span_id on every line when tracing is on.
  mixin: traceMixin,
  level: process.env.LOG_LEVEL ?? 'info',
});

const GRID_CELL_CONCURRENCY = Number(process.env.GRID_CELL_CONCURRENCY ?? 12);
const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function safePublish(ch: string, event: StreamEvent | Record<string, unknown>): Promise<void> {
  try {
    await publish(ch, event);
  } catch (e) {
    log.warn({ err: errMsg(e), ch }, 'publish failed');
  }
}

/** Runs `fn` over items with at most `limit` in flight. */
export async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(runners);
}

// ───────────────────────── ingest ─────────────────────────

async function handleIngest(job: Job<IngestJob>): Promise<void> {
  const { fileId } = job.data;
  const db = getDb();
  const [file] = await db.select({ id: files.id, projectId: files.projectId, workspaceId: files.workspaceId, name: files.name }).from(files).where(eq(files.id, fileId));
  if (!file) {
    log.info({ fileId }, 'ingest: file no longer exists, skipping');
    return;
  }
  const emit = (status: FileStatus, error?: string) => {
    if (!file.projectId) return; // loose thread files have no project channel
    void safePublish(channel.files(file.projectId), { type: 'file.status', fileId, status, ...(error ? { error } : {}) });
  };

  const t0 = Date.now();
  try {
    await ingestFile(fileId, (s) => { if (s !== 'failed') emit(s); });
  } catch (e) {
    const msg = errMsg(e);
    emit('failed', msg);
    log.error({ fileId, err: msg }, 'ingest failed');
    await intakeHandler.afterIngest(fileId).catch(() => undefined); // Phase 13 — L1: triage waits for attachments
    throw e;
  }
  log.info({ fileId, ms: Date.now() - t0 }, 'ingested');
  await intakeHandler.afterIngest(fileId).catch((e) => log.warn({ fileId, err: errMsg(e) }, 'intake follow-up failed')); // Phase 13 — L1

  try {
    await summarizeFile(fileId);
    // let listeners refresh the summary / doc type
    emit('ready');
  } catch (e) {
    log.warn({ fileId, err: errMsg(e) }, 'summarizeFile failed (non-fatal)');
  }
  await emitDomainEvent(file.workspaceId, 'file.ready', { type: 'file', id: fileId }, { projectId: file.projectId, name: file.name });
}

// ───────────────────────── grid ─────────────────────────

async function handleGrid(job: Job<GridJob>): Promise<void> {
  // Phase 7 — B: runGridJob orders conditional columns, keeps verified / locked / edited cells and skips manual columns.
  const { gridId } = job.data;
  const r = await runGridJob(job.data, {
    publish: (e) => safePublish(channel.grid(gridId), e),
    progress: (pct) => job.updateProgress(pct).catch(() => undefined),
    warn: (data, msg) => log.warn(data, msg),
    concurrency: GRID_CELL_CONCURRENCY,
  });
  log.info({ gridId, ...r }, 'grid run finished');
}

// ───────────────────────── agent ─────────────────────────

const TERMINAL: AgentRunStatus[] = ['completed', 'failed', 'cancelled'];

async function handleAgent(job: Job<AgentJob>): Promise<void> {
  const { runId, action } = job.data;
  const ch = channel.agent(runId);
  const emit = (e: StreamEvent) => { void safePublish(ch, e); };
  try {
    if (action === 'plan') await planAgentRun(runId, emit);
    else await executeAgentRun(runId, emit);
  } catch (e) {
    const msg = errMsg(e);
    log.error({ runId, action, err: msg }, 'agent job failed');
    const db = getDb();
    const [run] = await db.select({ status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, runId));
    if (run && !TERMINAL.includes(run.status)) {
      await db.update(agentRuns).set({ status: 'failed', error: msg.slice(0, 2000), updatedAt: new Date() })
        .where(eq(agentRuns.id, runId));
      await safePublish(ch, { type: 'error', message: msg });
      await safePublish(ch, { type: 'agent.status', runId, status: 'failed' });
    }
    throw e;
  }
}

// ───────────────────────── retention ─────────────────────────

const RETENTION_LOCK = 'edura:worker:retention-lock';

export async function retentionSweep(): Promise<{ threads: number; files: number }> {
  const redis = redisConnection();
  const got = await redis.set(RETENTION_LOCK, String(process.pid), 'EX', 50 * 60, 'NX');
  if (!got) return { threads: 0, files: 0 }; // another worker swept recently

  // Phase 7 — C: per-project retention, recycle-bin purge, expired admin exports (independent of the Assist retention period).
  const vault = await vaultGovernanceSweep((what, e) => log.warn({ what, err: errMsg(e) }, 'vault governance sweep'));
  if (vault.recycledByRetention || vault.purgedProjects || vault.purgedFiles || vault.expiredExports) log.info(vault, 'vault governance sweep');

  const db = getDb();
  let threadCount = 0;
  let fileCount = 0;
  const wss = await db.select({ id: workspaces.id, settings: workspaces.settings }).from(workspaces);
  for (const ws of wss) {
    const days = Number(ws.settings?.retentionDays ?? 0);
    if (!(days > 0)) continue;
    const r = await sweepWorkspace(ws.id, days, (fileId, e) => log.warn({ fileId, err: errMsg(e) }, 'retention: delete file failed'));
    threadCount += r.threads;
    fileCount += r.files;
  }
  if (threadCount || fileCount) log.info({ threads: threadCount, files: fileCount }, 'retention sweep');
  return { threads: threadCount, files: fileCount };
}

// ───────────────────────── bootstrap ─────────────────────────

function attach<T>(w: Worker<T>, name: string) {
  w.on('failed', (job, err) => log.warn({ queue: name, jobId: job?.id, err: err.message }, 'job failed'));
  w.on('error', (err) => log.error({ queue: name, err: err.message }, 'worker error'));
  w.on('completed', (job) => log.debug({ queue: name, jobId: job.id }, 'job completed'));
  return w;
}

async function main(): Promise<void> {
  const connection = redisConnection();
  const workers = [
    attach(new Worker<IngestJob>(QUEUES.ingest, handleIngest, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.INGEST_CONCURRENCY ?? 2),
    }), 'ingest'),
    attach(new Worker<GridJob>(QUEUES.grid, handleGrid, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.GRID_JOB_CONCURRENCY ?? 2),
    }), 'grid'),
    attach(new Worker<AgentJob>(QUEUES.agent, handleAgent, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.AGENT_CONCURRENCY ?? 4),
      lockDuration: 5 * 60 * 1000,
    }), 'agent')
      // Phase 11 — J (F15): a job BullMQ gives up on (stalled too often) never reaches handleAgent's catch.
      .on('failed', (job, err) => { void onAgentJobFailed(job, err).catch((e) => log.warn({ err: errMsg(e) }, 'agent failed handler')); }),
    attach(new Worker<ContractJob>(QUEUES.contract, contractsHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.CONTRACT_JOB_CONCURRENCY ?? 2), lockDuration: 5 * 60 * 1000,
    }), 'contract'),
    attach(new Worker<WatchJob>(QUEUES.watch, watchHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.WATCH_JOB_CONCURRENCY ?? 2),
    }), 'watch'),
    attach(new Worker<ChronologyJob>(QUEUES.chronology, chronologyHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.CHRONOLOGY_JOB_CONCURRENCY ?? 2), lockDuration: 10 * 60 * 1000,
    }), 'chronology'),
    attach(new Worker<IntakeJob>(QUEUES.intake, intakeHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.INTAKE_JOB_CONCURRENCY ?? 2), lockDuration: 5 * 60 * 1000,
    }), 'intake'),
    // Phase 4
    attach(new Worker<ResearchJob>(QUEUES.research, researchHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.RESEARCH_JOB_CONCURRENCY ?? 2), lockDuration: 15 * 60 * 1000,
    }), 'research'),
    attach(new Worker<CiteCheckJob>(QUEUES.citecheck, citecheckHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.CITECHECK_JOB_CONCURRENCY ?? 2), lockDuration: 10 * 60 * 1000,
    }), 'citecheck'),
    attach(new Worker<PrecedentJob>(QUEUES.precedent, precedentHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.PRECEDENT_JOB_CONCURRENCY ?? 2), lockDuration: 10 * 60 * 1000,
    }), 'precedent'),
    attach(new Worker<DmsJob>(QUEUES.dms, dmsHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.DMS_JOB_CONCURRENCY ?? 2), lockDuration: 15 * 60 * 1000,
    }), 'dms'),
    attach(new Worker<ChannelsJob>(QUEUES.channels, channelsHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.CHANNELS_JOB_CONCURRENCY ?? 4),
    }), 'channels'),
    // Phase 5
    attach(new Worker<GraphJob>(QUEUES.graph, graphHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.GRAPH_JOB_CONCURRENCY ?? 2), lockDuration: 10 * 60 * 1000,
    }), 'graph'),
    attach(new Worker<EvalJob>(QUEUES.eval, evalHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.EVAL_JOB_CONCURRENCY ?? 1), lockDuration: 30 * 60 * 1000,
    }), 'eval'),
    attach(new Worker<SiemJob>(QUEUES.siem, siemHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.SIEM_JOB_CONCURRENCY ?? 2),
    }), 'siem'),
    attach(new Worker<MailJob>(QUEUES.mail, mailHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.MAIL_JOB_CONCURRENCY ?? 2), lockDuration: 10 * 60 * 1000,
    }), 'mail'),
    attach(new Worker<WebhooksJob>(QUEUES.webhooks, webhooksHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.WEBHOOK_JOB_CONCURRENCY ?? 8),
    }), 'webhooks'),
    attach(new Worker<ReembedJob>(QUEUES.reembed, reembedHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.REEMBED_JOB_CONCURRENCY ?? 1), lockDuration: 10 * 60 * 1000,
    }), 'reembed'),
    // Phase 7 — admin and large grid exports (formerly in-process in the API)
    attach(new Worker<ExportsJob>(QUEUES.exports, exportsHandler.process, {
      connection, prefix: queuePrefix(), concurrency: Number(process.env.EXPORTS_JOB_CONCURRENCY ?? 2), lockDuration: 10 * 60 * 1000,
    }), 'exports'),
  ];
  log.info({ queues: Object.values(QUEUES) }, 'worker started');

  const sweep = () => retentionSweep().catch((e) => log.error({ err: errMsg(e) }, 'retention sweep failed'));
  const firstSweep = setTimeout(sweep, 30_000);
  const sweeper = setInterval(sweep, RETENTION_INTERVAL_MS);

  // Phase 2 periodic work: each module's tick() about once a minute, one worker at a time.
  const tickers: Record<string, { tick(now: Date): Promise<void> }> = {
    contracts: contractsHandler, matters: mattersHandler, schedules: schedulesHandler, watch: watchHandler,
    chronology: chronologyHandler, intake: intakeHandler,
    research: researchHandler, citecheck: citecheckHandler, precedent: precedentHandler, dms: dmsHandler, channels: channelsHandler,
    graph: graphHandler, eval: evalHandler, siem: siemHandler, mail: mailHandler,
    webhooks: webhooksHandler, reembed: reembedHandler, exports: exportsHandler,
    billing: billingHandler, // Phase 11 — B1
    insightsWeekly: { tick: async (now: Date) => { const n = await runWeeklyInsightQuestions(now); if (n) log.info({ sent: n }, 'weekly insight questions emailed'); } }, // Phase 11 — B3
    status: { tick: (now: Date) => recordStatusSample(now) }, // Phase 11 — B4
    // Phase 11 — J: stale grid cells (F6) and dead agent runs (F15).
    grids: { tick: async () => { const r = await sweepGrids(); if (r.cells) log.warn(r, 'recovered stale grid cells'); } },
    agents: { tick: async () => { const n = await sweepAgentRuns(); if (n) log.warn({ runs: n }, 'failed stale agent runs'); } },
    adoption: { tick: async (now: Date) => { const n = await tickAdoption(now, (m) => log.warn(m)); if (n) log.info({ workspaces: n }, 'adoption rollup'); } }, // Phase 13 — V
  };
  const runTicks = async () => {
    for (const [name, mod] of Object.entries(tickers)) {
      try {
        if (await tryLock('tick:' + name, 55)) await mod.tick(new Date());
      } catch (e) {
        log.error({ ticker: name, err: errMsg(e) }, 'tick failed');
      }
    }
  };
  // Phase 6: /live, /ready and /metrics for probes and Prometheus.
  // A port clash (e.g. a second local worker) only loses the endpoints, never the worker.
  const health = startHealthServer(Number(process.env.WORKER_HEALTH_PORT ?? 9464))
    .catch((e) => { log.warn({ err: errMsg(e) }, 'health server not started'); return null; });
  const ticker = setInterval(() => void runTicks(), 60_000);
  const firstTick = setTimeout(() => void runTicks(), 5_000);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, 'shutting down');
    clearTimeout(firstSweep);
    clearInterval(sweeper);
    clearTimeout(firstTick);
    clearInterval(ticker);
    void health.then((s) => s?.close());
    const force = setTimeout(() => { log.error('forced exit after timeout'); process.exit(1); }, 30_000);
    force.unref();
    try {
      await Promise.all(workers.map((w) => w.close()));
      await closeSweeperQueues();
      await closeDb();
      await connection.quit().catch(() => undefined);
    } catch (e) {
      log.error({ err: errMsg(e) }, 'error during shutdown');
    }
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

if (require.main === module) {
  main().catch((e) => {
    log.fatal({ err: errMsg(e) }, 'worker failed to start');
    process.exit(1);
  });
}

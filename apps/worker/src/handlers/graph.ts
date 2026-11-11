import type { Job } from 'bullmq';
import pino from 'pino';
import { redisConnection, type GraphJob } from '@edura/queue';
import { graphChangedSince, graphStaleActs, queueActRefresh, runGraphJob, type EurlexGraphClient, type GraphIngestResult } from '@edura/ai';

// Phase 5 — Knowledge graph worker. Owned by the Knowledge graph agent (see docs/06-phase5-contracts.md).
// process(): consumer for the 'graph' queue ('ingest' one source object; 'refresh' one EU act from EUR-Lex).
// tick(): about once a minute under a Redis lock (main.ts): indexes contracts / matters / chronologies changed
// since the last tick (a cursor in Redis), and refreshes a few EU acts whose relations are stale (7 days).

const log = pino({ name: 'edura-worker:graph', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function process(job: Job<GraphJob>): Promise<void> {
  const started = Date.now();
  try {
    const out = await runGraphJob(job.data, { refreshAct: refreshActLater });
    log.info({ job: job.data, ...out, ms: Date.now() - started }, 'graph job finished');
  } catch (e) {
    log.warn({ job: job.data, err: errMsg(e) }, 'graph job failed');
    throw e;
  }
}

/** Research ingests queue an EUR-Lex refresh per act (deduped for 6 hours). */
async function refreshActLater(celex: string): Promise<void> {
  await queueActRefresh(celex);
}

const CURSOR_KEY = 'edura:graph:cursor';
const BATCH = 25;

/** Index the workspace objects changed after `since`; returns the new cursor (the last object's update time). */
export async function syncChanges(since: Date, limit = BATCH, workspaceId?: string): Promise<{ cursor: Date; ingested: number; result: GraphIngestResult }> {
  const changed = await graphChangedSince(since, limit, workspaceId);
  const result: GraphIngestResult = { nodes: 0, edges: 0 };
  let cursor = since;
  for (const c of changed) {
    try {
      const r = await runGraphJob({ action: 'ingest', source: c.source, sourceId: c.id });
      result.nodes += r.nodes; result.edges += r.edges;
    } catch (e) {
      log.warn({ source: c.source, id: c.id, err: errMsg(e) }, 'graph sync of one object failed');
    }
    if (c.updatedAt > cursor) cursor = c.updatedAt;
  }
  return { cursor, ingested: changed.length, result };
}

export interface GraphTickOptions { client?: EurlexGraphClient; refreshActs?: boolean }

export async function tick(now: Date, opts: GraphTickOptions = {}): Promise<void> {
  const redis = redisConnection();
  const raw = await redis.get(CURSOR_KEY);
  // First run: start a day back (older objects are indexed with "Index workspace" on the Graph page).
  const since = raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw) : new Date(now.getTime() - 86_400_000);
  const out = await syncChanges(since);
  if (out.cursor.getTime() !== since.getTime() || !raw) await redis.set(CURSOR_KEY, (out.cursor > since ? out.cursor : since).toISOString());
  if (out.ingested) log.info({ ingested: out.ingested, ...out.result }, 'graph sync');

  const refresh = opts.refreshActs ?? (globalThis.process.env.GRAPH_EURLEX_REFRESH ?? 'on').toLowerCase() !== 'off';
  if (!refresh) return;
  for (const celex of await graphStaleActs(7, 2)) {
    try {
      const r = await runGraphJob({ action: 'refresh', sourceId: celex }, { client: opts.client });
      log.info({ celex, ...r }, 'EU act refreshed');
    } catch (e) {
      log.warn({ celex, err: errMsg(e) }, 'EU act refresh failed');
    }
  }
}

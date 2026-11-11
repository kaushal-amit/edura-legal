/**
 * Best-effort hand-off to the `graph` queue from other modules (citator, research). Never throws and never
 * blocks long: graph ingestion must not affect the feature that feeds it. Set `EDURA_GRAPH_AUTO_INGEST=off`
 * to disable the automatic hand-off.
 */
import { enqueueGraph, tryLock, type GraphJob } from '@edura/queue';

const TIMEOUT_MS = 3000;

async function withTimeout<T>(p: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), TIMEOUT_MS); })]);
  } finally {
    clearTimeout(timer);
  }
}

export const graphAutoIngestEnabled = () => (process.env.EDURA_GRAPH_AUTO_INGEST ?? 'on').toLowerCase() !== 'off';

/** Queue a graph job; resolves false when disabled or when the queue is unreachable. */
export async function queueGraphJob(job: GraphJob): Promise<boolean> {
  if (!graphAutoIngestEnabled()) return false;
  try {
    return !!(await withTimeout(enqueueGraph(job)));
  } catch (err) {
    console.warn('[graph] could not queue ingestion:', err instanceof Error ? err.message : err);
    return false;
  }
}

/** Queue an EUR-Lex refresh of one act at most every 6 hours (a Redis lock dedupes requests). */
export async function queueActRefresh(celex: string): Promise<boolean> {
  if (!graphAutoIngestEnabled()) return false;
  try {
    const got = await withTimeout(tryLock(`graph:celex:${celex}`, 6 * 3600));
    if (!got) return false;
    return queueGraphJob({ action: 'refresh', source: 'celex', sourceId: celex });
  } catch {
    return false;
  }
}

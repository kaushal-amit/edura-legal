import type { Job } from 'bullmq';
import pino from 'pino';
import { adminExports, and, eq, getDb, gridExports, inArray, lt, sql } from '@edura/db';
import { enqueueExports, type ExportsJob } from '@edura/queue';
import { EXPORT_STUCK_MS, expireAdminExports, runAdminExport, runGridExport } from '@edura/ai';

// Phase 7 — background exports on the worker ('exports' queue, registered in main.ts).
//   admin — build an admin CSV (audit / usage / query history) for an `admin_exports` row, encrypted with the workspace key.
//   grid  — build a large review-grid export for a `grid_exports` row and notify the requester (grid.export_ready).
// Both claim their row with a conditional update (queued -> running) before generating, so a duplicate or re-queued job is a no-op.
// tick(): about once a minute — expires old admin exports and re-enqueues jobs left 'queued' / 'running' for more than
// 10 minutes (API/worker restarted before the job ran, or while it was running).

const log = pino({ name: 'edura-exports', level: globalThis.process.env.LOG_LEVEL ?? 'info' });
const warn = (msg: string) => log.warn(msg);

export async function process(job: Job<ExportsJob>): Promise<void> {
  const { kind, exportId } = job.data;
  const ran = kind === 'admin' ? await runAdminExport(exportId, warn) : await runGridExport(exportId, warn);
  log.info({ kind, exportId, ran }, ran ? 'export processed' : 'export already claimed or finished, skipped');
}

type Row = { id: string; status: string; createdAt: Date; metadata: Record<string, unknown> };

/** When the row last made progress: the latest of its creation, claim and re-queue times. */
function lastActivity(r: Row): number {
  const t = (v: unknown) => (typeof v === 'string' ? Date.parse(v) : NaN);
  return Math.max(r.createdAt.getTime(), t(r.metadata?.claimedAt) || 0, t(r.metadata?.requeuedAt) || 0);
}

/** Re-enqueues stuck jobs of one table. Returns the ids re-queued. */
async function requeueStuck(kind: 'admin' | 'grid', now: Date): Promise<string[]> {
  const db = getDb();
  const t = kind === 'admin' ? adminExports : gridExports;
  const cutoff = new Date(now.getTime() - EXPORT_STUCK_MS);
  const rows: Row[] = await db.select({ id: t.id, status: t.status, createdAt: t.createdAt, metadata: t.metadata }).from(t)
    .where(and(inArray(t.status, ['queued', 'pending', 'running']), lt(t.createdAt, cutoff)));
  const out: string[] = [];
  for (const r of rows) {
    if (lastActivity(r) > cutoff.getTime()) continue;
    // A 'running' row whose job died goes back to 'queued' (conditional on it still being 'running'); the job re-claims it.
    if (r.status === 'running') {
      const back = await db.update(t).set({ status: 'queued' }).where(and(eq(t.id, r.id), eq(t.status, 'running'))).returning({ id: t.id });
      if (!back.length) continue;
    }
    await db.update(t).set({ metadata: sql`${t.metadata} || ${JSON.stringify({ requeuedAt: now.toISOString() })}::jsonb` }).where(eq(t.id, r.id));
    await enqueueExports({ kind, exportId: r.id });
    out.push(r.id);
  }
  return out;
}

export async function tick(now: Date): Promise<void> {
  await expireAdminExports();
  for (const kind of ['admin', 'grid'] as const) {
    const ids = await requeueStuck(kind, now);
    if (ids.length) log.warn({ kind, ids }, 're-queued stuck exports');
  }
}

/**
 * Phase 11 — J: job reliability sweepers against the docker Postgres / Redis (skipped when unreachable).
 *  - F6: a grid cell left `running` by a dead job is put back to `pending` and its grid is queued again.
 *  - F15: an agent run whose job BullMQ failed for good (stalled) ends `failed` with a clear error; runs stuck in
 *    `running` with no live job are failed by the sweeper; a job that will be retried leaves its run alone.
 * Jobs go to the `bull-test` queue prefix (vitest config), never to a dev worker.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS, GRID_CELL_STALE_MS } from '@edura/shared';

db.loadEnv();
async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from grid_cells limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await reachable();
if (!hasDb) console.warn('[sweepers-p11.test] Postgres not reachable: skipping');

describe.skipIf(!hasDb)('Phase 11 — J sweepers', () => {
  const d = new Proxy({} as ReturnType<typeof db.getDb>, { get: (_t, k) => { const real = db.getDb(); const v = Reflect.get(real, k); return typeof v === 'function' ? v.bind(real) : v; } });
  const tag = randomUUID().slice(0, 8);
  let workspaceId: string; let userId: string; let gridId: string;
  let staleCell: string; let freshCell: string;
  let sweepers: typeof import('../src/sweepers-p11.js');

  beforeAll(async () => {
    sweepers = await import('../src/sweepers-p11.js');
    const [u] = await d.insert(db.users).values({ email: `sweep-${tag}@test.edura.test`, name: 'Sweep Tester' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: `Sweepers ${tag}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.memberships).values({ workspaceId, userId, role: 'owner' });
    const [p] = await d.insert(db.projects).values({ workspaceId, ownerId: userId, name: 'Sweep project' }).returning();
    const fs = await d.insert(db.files).values([0, 1].map((i) => ({
      workspaceId, projectId: p!.id, uploadedBy: userId, name: `f${i}.txt`, mimeType: 'text/plain', ext: 'txt', sizeBytes: 1, sha256: 'x',
      storageKey: `${workspaceId}/sweep-${tag}-${i}.enc`, status: 'ready' as const,
    }))).returning();
    const [g] = await d.insert(db.grids).values({ workspaceId, projectId: p!.id, ownerId: userId, name: 'Sweep grid' }).returning();
    gridId = g!.id;
    const [col] = await d.insert(db.gridColumns).values({ gridId, ordinal: 0, title: 'Q', prompt: 'Q?', type: 'text' }).returning();
    const rows = await d.insert(db.gridRows).values(fs.map((f, i) => ({ gridId, fileId: f.id, ordinal: i }))).returning();
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    const cells = await d.insert(db.gridCells).values([
      { gridId, rowId: rows[0]!.id, columnId: col!.id, status: 'running' as const, updatedAt: hourAgo },
      { gridId, rowId: rows[1]!.id, columnId: col!.id, status: 'running' as const, updatedAt: new Date() },
    ]).returning();
    staleCell = cells[0]!.id; freshCell = cells[1]!.id;
  });

  afterAll(async () => {
    await sweepers?.closeSweeperQueues();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    if (userId) await d.delete(db.users).where(db.eq(db.users.id, userId));
    try { (await import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
    await db.closeDb();
  });

  it('F6: a stale running cell is recovered to pending and its grid is queued; a fresh one is left alone', async () => {
    expect(GRID_CELL_STALE_MS).toBeGreaterThan(0);
    const r = await sweepers.sweepGrids();
    expect(r.cells).toBeGreaterThanOrEqual(1);
    const cells = await d.select({ id: db.gridCells.id, status: db.gridCells.status }).from(db.gridCells).where(db.eq(db.gridCells.gridId, gridId));
    expect(cells.find((c) => c.id === staleCell)!.status).toBe('pending');
    expect(cells.find((c) => c.id === freshCell)!.status).toBe('running');
    const { Queue } = await import('bullmq');
    const { QUEUES, queuePrefix, redisConnection } = await import('@edura/queue');
    const q = new Queue(QUEUES.grid, { connection: redisConnection(), prefix: queuePrefix() });
    const jobs = await q.getJobs(['waiting', 'delayed', 'prioritized'], 0, 5000);
    const mine = jobs.filter((j) => j?.data?.gridId === gridId);
    expect(mine.length).toBeGreaterThanOrEqual(1);
    expect(mine[0]!.data.cellIds).toBeUndefined(); // a full run: picks up every pending cell
    // A grid with a live (queued) job is not swept again: its job will pick the cells up.
    await d.update(db.gridCells).set({ status: 'running', updatedAt: new Date(Date.now() - 60 * 60_000) }).where(db.eq(db.gridCells.id, staleCell));
    await sweepers.sweepGrids();
    const [again] = await d.select({ status: db.gridCells.status }).from(db.gridCells).where(db.eq(db.gridCells.id, staleCell));
    expect(again!.status).toBe('running');
    for (const j of mine) await j.remove().catch(() => undefined);
    await sweepers.sweepGrids();
    const [now] = await d.select({ status: db.gridCells.status }).from(db.gridCells).where(db.eq(db.gridCells.id, staleCell));
    expect(now!.status).toBe('pending');
    for (const j of (await q.getJobs(['waiting', 'delayed', 'prioritized'], 0, 5000)).filter((x) => x?.data?.gridId === gridId)) await j.remove().catch(() => undefined);
    await q.close();
  });

  it('F15: a job failed for good (stalled) fails its run with a clear error; a retried one does not', async () => {
    const ctx = { sources: [], projectIds: [], fileIds: [] };
    const [run] = await d.insert(db.agentRuns).values({ workspaceId, userId, task: 'Stalls', context: ctx, status: 'running' }).returning();
    const retried = { data: { runId: run!.id, action: 'execute' }, getState: async () => 'delayed' } as unknown as Parameters<typeof sweepers.onAgentJobFailed>[0];
    expect(await sweepers.onAgentJobFailed(retried, new Error('boom'))).toBe(false);
    expect((await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.id, run!.id)))[0]!.status).toBe('running');
    const dead = { data: { runId: run!.id, action: 'execute' }, getState: async () => 'failed' } as unknown as Parameters<typeof sweepers.onAgentJobFailed>[0];
    expect(await sweepers.onAgentJobFailed(dead, new Error('job stalled more than allowable limit'))).toBe(true);
    const [after] = await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.id, run!.id));
    expect(after!.status).toBe('failed');
    expect(after!.error).toBe(sweepers.AGENT_JOB_LOST_MESSAGE);
    // A finished run is never touched.
    expect(await sweepers.onAgentJobFailed(dead, new Error('again'))).toBe(false);
  });

  it('F15: the sweeper fails runs stuck in running / planning with no live job; awaiting runs and fresh runs stay', async () => {
    const ctx = { sources: [], projectIds: [], fileIds: [] };
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    const rows = await d.insert(db.agentRuns).values([
      { workspaceId, userId, task: 'stuck running', context: ctx, status: 'running' as const, updatedAt: old },
      { workspaceId, userId, task: 'stuck planning', context: ctx, status: 'planning' as const, updatedAt: old },
      { workspaceId, userId, task: 'waiting on user', context: ctx, status: 'awaiting_input' as const, updatedAt: old },
      { workspaceId, userId, task: 'fresh', context: ctx, status: 'running' as const },
    ]).returning();
    expect(await sweepers.sweepAgentRuns()).toBeGreaterThanOrEqual(2);
    const after = await d.select({ id: db.agentRuns.id, status: db.agentRuns.status, error: db.agentRuns.error }).from(db.agentRuns)
      .where(db.inArray(db.agentRuns.id, rows.map((r) => r.id)));
    const by = new Map(after.map((r) => [r.id, r]));
    expect(by.get(rows[0]!.id)).toMatchObject({ status: 'failed', error: sweepers.AGENT_JOB_LOST_MESSAGE });
    expect(by.get(rows[1]!.id)!.status).toBe('failed');
    expect(by.get(rows[2]!.id)!.status).toBe('awaiting_input');
    expect(by.get(rows[3]!.id)!.status).toBe('running');
  });
});

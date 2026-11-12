/**
 * Exports worker (admin CSV exports + grid exports): process() claims the row before generating (idempotent) and
 * writes an encrypted CSV; tick() re-queues exports stuck in queued/running for more than 10 minutes and leaves
 * recent ones alone. Needs the docker Postgres (and Redis for the enqueue); skipped when unreachable.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS } from '@edura/shared';
import { getStorage } from '@edura/retrieval';
import { process as processExport, tick } from '../src/handlers/exports.js';

db.loadEnv();
async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from admin_exports limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    const net = await import('node:net');
    const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:6379');
    await new Promise<void>((resolve, reject) => {
      const s = net.connect({ host: url.hostname, port: Number(url.port || 6379) });
      s.setTimeout(2000, () => { s.destroy(); reject(new Error('timeout')); });
      s.once('connect', () => { s.destroy(); resolve(); });
      s.once('error', reject);
    });
    return true;
  } catch {
    return false;
  }
}
const ok = await reachable();
if (!ok) console.warn('[exports.test] Postgres/Redis not reachable: skipping');

describe.skipIf(!ok)('exports handler', () => {
  // Lazy: a skipped suite (no database) must not open a connection while collecting.
  const d = new Proxy({} as ReturnType<typeof db.getDb>, { get: (_t, k) => { const real = db.getDb(); const v = Reflect.get(real, k); return typeof v === 'function' ? v.bind(real) : v; } });
  const tag = randomUUID().slice(0, 8);
  let workspaceId: string;
  let userId: string;
  const job = (kind: 'admin' | 'grid', exportId: string) => ({ data: { kind, exportId } }) as never;
  const mk = async (status: 'queued' | 'running', ageMin: number) => (await d.insert(db.adminExports).values({
    workspaceId, requestedBy: userId, kind: 'usage', status, params: { days: 1 }, expiresAt: new Date(Date.now() + 86_400_000),
    createdAt: new Date(Date.now() - ageMin * 60_000),
  }).returning())[0]!;
  const get = async (id: string) => (await d.select().from(db.adminExports).where(db.eq(db.adminExports.id, id)))[0]!;

  beforeAll(async () => {
    const [u] = await d.insert(db.users).values({ email: `exports-${tag}@test.edura.test`, name: 'Exports Tester' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: `Exports ${tag}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.usageEvents).values({ workspaceId, userId, feature: 'assist', model: 'mock', inputTokens: 1, outputTokens: 2 });
  });

  afterAll(async () => {
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    if (userId) await d.delete(db.users).where(db.eq(db.users.id, userId));
    try { (await import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
    await db.closeDb();
  });

  it('process() builds an encrypted CSV once; a duplicate job is a no-op', async () => {
    const row = await mk('queued', 0);
    await processExport(job('admin', row.id));
    const done = await get(row.id);
    expect(done).toMatchObject({ status: 'ready', rowCount: 1 });
    const blob = await getStorage().get(done.storageKey!);
    expect(blob.toString('utf8')).not.toContain('input_tokens'); // encrypted at rest
    await processExport(job('admin', row.id));
    expect((await get(row.id)).finishedAt!.getTime()).toBe(done.finishedAt!.getTime());
    await getStorage().delete(done.storageKey!).catch(() => undefined);
  });

  it('process() does not touch an export that is already running', async () => {
    const row = await mk('running', 0);
    await processExport(job('admin', row.id));
    expect((await get(row.id)).status).toBe('running');
  });

  it('tick() re-queues stuck exports and leaves recent ones alone', async () => {
    const stuckRunning = await mk('running', 15);
    const stuckQueued = await mk('queued', 15);
    const recent = await mk('running', 2);
    await tick(new Date());
    expect((await get(stuckRunning.id)).status).toBe('queued');
    expect((await get(stuckRunning.id)).metadata).toHaveProperty('requeuedAt');
    expect((await get(stuckQueued.id)).metadata).toHaveProperty('requeuedAt');
    expect((await get(recent.id)).status).toBe('running');
    // A second tick right away does not re-queue again (activity is recent).
    const before = (await get(stuckQueued.id)).metadata.requeuedAt;
    await tick(new Date());
    expect((await get(stuckQueued.id)).metadata.requeuedAt).toBe(before);
    // The re-queued job then runs.
    await processExport(job('admin', stuckRunning.id));
    expect((await get(stuckRunning.id)).status).toBe('ready');
  });

  it('tick() expires past-due ready exports', async () => {
    const [r] = await d.insert(db.adminExports).values({
      workspaceId, requestedBy: userId, kind: 'usage', status: 'ready', storageKey: `${workspaceId}/exports/none.enc`, expiresAt: new Date(Date.now() - 1000),
    }).returning();
    await tick(new Date());
    expect((await get(r!.id)).status).toBe('expired');
  });
});

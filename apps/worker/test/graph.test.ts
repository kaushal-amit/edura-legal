/**
 * Graph worker: a queued `ingest` job indexes a contract, and the incremental sync picks up workspace
 * objects changed after a cursor. Against the docker Postgres (skipped when unreachable); the Redis cursor
 * used by tick() is not touched.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Job } from 'bullmq';
import * as db from '@edura/db';
import type { GraphJob } from '@edura/queue';
import { DEFAULT_WORKSPACE_SETTINGS } from '@edura/shared';
import { process as processGraphJob, syncChanges } from '../src/handlers/graph.js';

db.loadEnv();
async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([db.getDb().execute(db.sql`select 1 from kg_nodes limit 1`), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 5000))]);
    return true;
  } catch { return false; }
}
const hasDb = await dbReachable();

describe.skipIf(!hasDb)('graph worker', () => {
  let workspaceId: string; let userId: string; let fileId: string;

  beforeAll(async () => {
    process.env.EDURA_GRAPH_AUTO_INGEST = 'off';
    const d = db.getDb();
    const stamp = randomUUID().slice(0, 8);
    const [u] = await d.insert(db.users).values({ email: `graph-worker-${stamp}@worker-test.edura.test`, name: 'Graph Worker' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: `Graph worker ${stamp}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.memberships).values({ workspaceId, userId, role: 'owner' });
    const [f] = await d.insert(db.files).values({ workspaceId, uploadedBy: userId, name: 'a.txt', mimeType: 'text/plain', ext: 'txt', sizeBytes: 1, sha256: 'x', storageKey: `test/${stamp}` }).returning();
    fileId = f!.id;
  });

  afterAll(async () => {
    delete process.env.EDURA_GRAPH_AUTO_INGEST;
    const d = db.getDb();
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    if (userId) await d.delete(db.users).where(db.eq(db.users.id, userId));
    try { (await import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
  });

  const nodes = () => db.getDb().select().from(db.kgNodes).where(db.eq(db.kgNodes.workspaceId, workspaceId));

  it('processes an ingest job for a contract', async () => {
    const [c] = await db.getDb().insert(db.contracts).values({ workspaceId, ownerId: userId, fileId, title: 'Lease', counterparty: 'Northwind Ltd' }).returning();
    await processGraphJob({ data: { action: 'ingest', workspaceId, source: 'contract', sourceId: c!.id } } as Job<GraphJob>);
    const keys = (await nodes()).map((n) => n.externalKey).sort();
    expect(keys).toEqual([`contract:${c!.id}`, 'entity:northwind']);
    await expect(processGraphJob({ data: { action: 'ingest', source: 'bogus' } } as unknown as Job<GraphJob>)).rejects.toThrow(/Unknown graph source/);
  });

  it('syncs objects changed after the cursor and advances it', async () => {
    const since = new Date(Date.now() - 1000);
    const [m] = await db.getDb().insert(db.matters).values({ workspaceId, ownerId: userId, name: 'Northwind lease dispute', clientName: 'Contoso' }).returning();
    const out = await syncChanges(since, 50, workspaceId);
    expect(out.ingested).toBeGreaterThanOrEqual(1);
    expect(out.cursor.getTime()).toBeGreaterThanOrEqual(m!.updatedAt.getTime());
    const keys = (await nodes()).map((n) => n.externalKey);
    expect(keys).toEqual(expect.arrayContaining([`matter:${m!.id}`, 'entity:contoso']));
  });
});

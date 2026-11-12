/**
 * Retention sweep against the docker Postgres: only Assist threads and their uploads are removed.
 * Vault project files and contract documents must survive, however old. Skipped when the DB is unreachable.
 * Sweeps only the workspace this test creates (sweepWorkspace), never the whole database.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS } from '@edura/shared';
import { sweepWorkspace } from '../src/retention.js';

db.loadEnv();
async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from files limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[retention.test] Postgres not reachable: skipping');

describe.skipIf(!hasDb)('retention sweep', () => {
  // Lazy: a skipped suite (no database) must not open a connection while collecting.
  const d = new Proxy({} as ReturnType<typeof db.getDb>, { get: (_t, k) => { const real = db.getDb(); const v = Reflect.get(real, k); return typeof v === 'function' ? v.bind(real) : v; } });
  const tag = randomUUID().slice(0, 8);
  const old = new Date(Date.now() - 40 * 86_400_000);
  let workspaceId: string;
  let userId: string;
  const ids: Record<string, string> = {};

  const file = async (name: string, at: Date, target: { projectId?: string; threadId?: string }) => {
    const [f] = await d.insert(db.files).values({
      workspaceId, uploadedBy: userId, name, mimeType: 'text/plain', ext: 'txt', sizeBytes: 1, sha256: name,
      storageKey: `retention-test/${tag}/${name}`, status: 'ready', createdAt: at, ...target,
    }).returning();
    ids[name] = f!.id;
  };

  beforeAll(async () => {
    const [u] = await d.insert(db.users).values({ email: `retention-${tag}@test.edura.test`, name: 'Retention Tester' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: `Retention ${tag}`, settings: { ...DEFAULT_WORKSPACE_SETTINGS, retentionDays: 30 }, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.memberships).values({ workspaceId, userId, role: 'owner' });

    const [stale] = await d.insert(db.threads).values({ workspaceId, ownerId: userId, title: 'stale', createdAt: old, updatedAt: old }).returning();
    const [active] = await d.insert(db.threads).values({ workspaceId, ownerId: userId, title: 'active', createdAt: old }).returning();
    const [project] = await d.insert(db.projects).values({ workspaceId, ownerId: userId, name: 'Vault project' }).returning();
    ids.stale = stale!.id;
    ids.active = active!.id;
    await file('stale-thread-upload', old, { threadId: stale!.id });
    await file('active-thread-old-upload', old, { threadId: active!.id });
    await file('orphan-upload', old, { threadId: randomUUID() });
    await file('vault-file', old, { projectId: project!.id });
    await file('contract-file', old, {}); // contract versions are stored with no project and no thread
  });

  afterAll(async () => {
    if (workspaceId) await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    if (userId) await d.delete(db.users).where(db.eq(db.users.id, userId));
    await db.closeDb();
  });

  it('removes stale threads and their uploads, and keeps Vault, contract and active-thread files', async () => {
    const r = await sweepWorkspace(workspaceId, 30);
    expect(r).toEqual({ threads: 1, files: 2 });

    const leftThreads = (await d.select({ id: db.threads.id }).from(db.threads).where(db.eq(db.threads.workspaceId, workspaceId))).map((t) => t.id);
    expect(leftThreads).toEqual([ids.active]);

    const leftFiles = new Set((await d.select({ id: db.files.id }).from(db.files).where(db.eq(db.files.workspaceId, workspaceId))).map((f) => f.id));
    expect(leftFiles.has(ids['stale-thread-upload']!)).toBe(false);
    expect(leftFiles.has(ids['orphan-upload']!)).toBe(false);
    expect(leftFiles.has(ids['active-thread-old-upload']!)).toBe(true);
    expect(leftFiles.has(ids['vault-file']!)).toBe(true);
    expect(leftFiles.has(ids['contract-file']!)).toBe(true);
  });

  it('does nothing when retention is off', async () => {
    expect(await sweepWorkspace(workspaceId, 0)).toEqual({ threads: 0, files: 0 });
  });
});

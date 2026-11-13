/**
 * Phase 13 — V: the adoption rollup ticker. Runs at most once per UTC hour (Redis lock keyed by the hour), rolls up
 * recently active workspaces, and the rollup it drives writes active days, milestones and daily metrics.
 * The DB part is skipped when Postgres is not reachable.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS } from '@edura/shared';
import { ADOPTION_LOCK_PREFIX, tickAdoption } from '../src/adoption-p13.js';

db.loadEnv();

describe('adoption ticker (unit)', () => {
  it('locks per hour and rolls up once per hour', async () => {
    const held = new Set<string>();
    const lock = async (key: string, ttl: number) => { expect(ttl).toBe(3600); if (held.has(key)) return false; held.add(key); return true; };
    let calls = 0;
    const rollupAll = async () => { calls++; return 4; };
    const t = new Date('2026-11-13T10:05:00Z');
    expect(await tickAdoption(t, undefined, { lock, rollupAll })).toBe(4);
    expect(await tickAdoption(new Date('2026-11-13T10:59:00Z'), undefined, { lock, rollupAll })).toBe(0);
    expect(await tickAdoption(new Date('2026-11-13T11:00:00Z'), undefined, { lock, rollupAll })).toBe(4);
    expect(calls).toBe(2);
    expect([...held]).toEqual([`${ADOPTION_LOCK_PREFIX}2026-11-13T10`, `${ADOPTION_LOCK_PREFIX}2026-11-13T11`]);
  });
});

async function reachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from adoption_daily limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await reachable();
if (!hasDb) console.warn('[adoption-p13.test] Postgres not reachable (or phase13-v.sql not applied): skipping the DB part');

describe.skipIf(!hasDb)('adoption ticker (database)', () => {
  const tag = randomUUID().slice(0, 8);
  let workspaceId = '';
  let userId = '';

  afterAll(async () => {
    if (workspaceId) {
      await db.getDb().delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await db.getDb().delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    if (userId) await db.getDb().delete(db.users).where(db.eq(db.users.id, userId));
    await db.closeDb();
  });

  it('rolls up a recently active workspace: active day, milestones and daily metrics', async () => {
    const ai = await import('@edura/ai');
    const d = db.getDb();
    const [u] = await d.insert(db.users).values({ email: `adopt-${tag}@test.edura.test`, name: 'Adoption Tester' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: `Adoption ${tag}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.memberships).values({ workspaceId, userId, role: 'owner' });
    const now = new Date();
    await d.insert(db.auditEvents).values([
      { workspaceId, userId, action: 'file.upload', createdAt: new Date(now.getTime() - 60_000) },
      { workspaceId, userId, action: 'thread.message', createdAt: new Date(now.getTime() - 30_000) },
    ]);
    expect(await ai.adoptionWorkspacesToRoll(3, now)).toContain(workspaceId);

    const n = await tickAdoption(now, () => undefined, {
      lock: async () => true,
      rollupAll: async (at) => { await ai.rollupAdoption(workspaceId, { now: at }); return 1; },
    });
    expect(n).toBe(1);
    const today = now.toISOString().slice(0, 10);
    const [dayRow] = await d.select().from(db.adoptionUserDays).where(db.and(db.eq(db.adoptionUserDays.workspaceId, workspaceId), db.eq(db.adoptionUserDays.day, today)));
    expect(dayRow).toMatchObject({ userId, actions: 2 });
    expect([...dayRow!.features].sort()).toEqual(['assist', 'vault']);
    const stones = await d.select().from(db.adoptionMilestones).where(db.eq(db.adoptionMilestones.workspaceId, workspaceId));
    expect(stones.map((s) => s.milestone).sort()).toEqual(['first_upload', 'joined']);
    const [daily] = await d.select().from(db.adoptionDaily).where(db.and(db.eq(db.adoptionDaily.workspaceId, workspaceId), db.eq(db.adoptionDaily.day, today)));
    expect(daily!.metrics).toMatchObject({ dau: 1, wau: 1, mau: 1, members: 1, activeSeats30: 1 });
    const rows = await d.select().from(db.adoptionDaily).where(db.eq(db.adoptionDaily.workspaceId, workspaceId));
    expect(rows).toHaveLength(120); // first rollup backfills 120 days
  });
});

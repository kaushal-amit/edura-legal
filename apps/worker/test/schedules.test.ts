/**
 * Scheduled agents: cron next-run maths (pure) and tick() against the docker Postgres
 * (a due schedule creates a run; auto-approve; completion notification). DB part skipped when unreachable.
 * Note: tick() enqueues real `plan` / `execute` jobs on the agent queue, like POST /agents/runs.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as db from '@edura/db';
import { DEFAULT_WORKSPACE_SETTINGS, PREVIEW_TERMS_VERSION } from '@edura/shared';
import { nextScheduleRun, tick } from '../src/handlers/schedules.js';

describe('cron next-run maths', () => {
  it('computes the next fire time in the schedule time zone', () => {
    const from = new Date('2026-03-02T10:30:00Z'); // Monday
    expect(nextScheduleRun('0 8 * * *', 'UTC', from)!.toISOString()).toBe('2026-03-03T08:00:00.000Z');
    expect(nextScheduleRun('0 9 * * 1-5', 'UTC', new Date('2026-03-06T10:00:00Z'))!.toISOString()).toBe('2026-03-09T09:00:00.000Z'); // Fri → Mon
    expect(nextScheduleRun('0 9 * * 1', 'UTC', from)!.toISOString()).toBe('2026-03-09T09:00:00.000Z');
    // 10:30Z is 05:30 in New York (EST, UTC-5 before DST starts on 8 March 2026): fires the same day.
    expect(nextScheduleRun('0 8 * * *', 'America/New_York', from)!.toISOString()).toBe('2026-03-02T13:00:00.000Z');
    // After DST (EDT, UTC-4).
    expect(nextScheduleRun('0 8 * * *', 'America/New_York', new Date('2026-03-10T00:00:00Z'))!.toISOString()).toBe('2026-03-10T12:00:00.000Z');
    expect(nextScheduleRun('30 7 * * *', 'Europe/London', new Date('2026-07-01T07:00:00Z'))!.toISOString()).toBe('2026-07-02T06:30:00.000Z');
  });

  it('is strictly after `from` and rejects invalid expressions', () => {
    const at = new Date('2026-03-03T08:00:00Z');
    expect(nextScheduleRun('0 8 * * *', 'UTC', at)!.toISOString()).toBe('2026-03-04T08:00:00.000Z');
    expect(nextScheduleRun('not a cron', 'UTC', at)).toBeNull();
    expect(nextScheduleRun('0 8 * *', 'UTC', at)).toBeNull();
    expect(nextScheduleRun('0 0 8 * * *', 'UTC', at)).toBeNull(); // 6 fields (seconds) not accepted
  });
});

db.loadEnv();
async function dbReachable(): Promise<boolean> {
  try {
    await Promise.race([
      db.getDb().execute(db.sql`select 1 from agent_schedules limit 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ]);
    return true;
  } catch {
    return false;
  }
}
const hasDb = await dbReachable();
if (!hasDb) console.warn('[schedules.test] Postgres not reachable: skipping tick() tests');

describe.skipIf(!hasDb)('schedules tick()', () => {
  // Lazy: a skipped suite (no database) must not open a connection while collecting.
  const d = new Proxy({} as ReturnType<typeof db.getDb>, { get: (_t, k) => { const real = db.getDb(); const v = Reflect.get(real, k); return typeof v === 'function' ? v.bind(real) : v; } });
  const tag = randomUUID().slice(0, 8);
  let workspaceId: string;
  let userId: string;
  let scheduleId: string;

  beforeAll(async () => {
    const [u] = await d.insert(db.users).values({ email: `sched-${tag}@test.edura.test`, name: 'Schedule Tester' }).returning();
    userId = u!.id;
    const [w] = await d.insert(db.workspaces).values({ name: `Schedules ${tag}`, settings: DEFAULT_WORKSPACE_SETTINGS, wrappedDataKey: db.newWrappedDataKey() }).returning();
    workspaceId = w!.id;
    await d.insert(db.memberships).values({ workspaceId, userId, role: 'member' });
    // Phase 11: agent schedules are a preview feature (terms accepted + switched on by an admin).
    await d.insert(db.previewTermsAcceptances).values({ workspaceId, termsVersion: PREVIEW_TERMS_VERSION, acceptedBy: userId });
    await d.insert(db.featureSettings).values({ workspaceId, key: 'agent_schedules', enabled: true, scope: 'workspace' });
  });

  afterAll(async () => {
    if (workspaceId) {
      await d.delete(db.auditEvents).where(db.eq(db.auditEvents.workspaceId, workspaceId));
      await d.delete(db.workspaces).where(db.eq(db.workspaces.id, workspaceId));
    }
    if (userId) await d.delete(db.users).where(db.eq(db.users.id, userId));
    try { (await import('@edura/queue')).redisConnection().disconnect(); } catch { /* never opened */ }
    await db.closeDb();
  });

  it('a due schedule creates a run (like POST /agents/runs) and advances nextRunAt', async () => {
    const now = new Date();
    const [s] = await d.insert(db.agentSchedules).values({
      workspaceId, userId, name: 'Morning sweep', task: 'Summarise new regulatory changes', context: { sources: [], projectIds: [], fileIds: [] },
      cron: '0 8 * * *', timezone: 'UTC', autoApprove: true, enabled: true, nextRunAt: new Date(now.getTime() - 60_000),
    }).returning();
    scheduleId = s!.id;
    // A disabled schedule and a future one must not fire.
    await d.insert(db.agentSchedules).values([
      { workspaceId, userId, name: 'Off', task: 'x', context: { sources: [], projectIds: [], fileIds: [] }, cron: '0 8 * * *', enabled: false, nextRunAt: new Date(now.getTime() - 60_000) },
      { workspaceId, userId, name: 'Later', task: 'x', context: { sources: [], projectIds: [], fileIds: [] }, cron: '0 8 * * *', enabled: true, nextRunAt: new Date(now.getTime() + 3_600_000) },
    ]);

    await tick(now);
    const runs = await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.workspaceId, workspaceId));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ userId, task: 'Summarise new regulatory changes', threadId: null });
    const [after] = await d.select().from(db.agentSchedules).where(db.eq(db.agentSchedules.id, scheduleId));
    expect(after!.lastRunId).toBe(runs[0]!.id);
    expect(after!.lastRunAt).toBeTruthy();
    expect(after!.nextRunAt!.getTime()).toBe(nextScheduleRun('0 8 * * *', 'UTC', now)!.getTime());
    expect((after!.metadata as { autoApproveRunId?: string }).autoApproveRunId).toBe(runs[0]!.id);
    const audit = await d.select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'schedule.run')));
    expect(audit).toHaveLength(1);

    // A second tick at the same time does not fire again.
    await tick(now);
    expect(await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.workspaceId, workspaceId))).toHaveLength(1);
  });

  it('auto-approves a planned run once (mirrors POST /agents/runs/:id/approve)', async () => {
    // A separate run row so the real worker (if running) is not planning it concurrently.
    const [run] = await d.insert(db.agentRuns).values({
      workspaceId, userId, task: 'Planned task', context: { sources: [], projectIds: [], fileIds: [] }, status: 'awaiting_approval',
      plan: [{ id: 's1', title: 'Analyse', kind: 'analyze', status: 'pending' }],
    }).returning();
    const [s] = await d.select().from(db.agentSchedules).where(db.eq(db.agentSchedules.id, scheduleId));
    await d.update(db.agentSchedules).set({ lastRunId: run!.id, metadata: { ...(s!.metadata as object), autoApproveRunId: run!.id } }).where(db.eq(db.agentSchedules.id, scheduleId));

    await tick(new Date());
    const [r] = await d.select().from(db.agentRuns).where(db.eq(db.agentRuns.id, run!.id));
    expect(r!.status).not.toBe('awaiting_approval');
    const approvals = await d.select().from(db.auditEvents).where(db.and(db.eq(db.auditEvents.workspaceId, workspaceId), db.eq(db.auditEvents.action, 'agent.approve')));
    expect(approvals.filter((a) => a.resourceId === run!.id)).toHaveLength(1);
    const [s2] = await d.select().from(db.agentSchedules).where(db.eq(db.agentSchedules.id, scheduleId));
    expect((s2!.metadata as { autoApproveRunId?: string | null }).autoApproveRunId).toBeNull();
  });

  it('notifies the owner once when the run completes', async () => {
    const [run] = await d.insert(db.agentRuns).values({
      workspaceId, userId, task: 'Done task', context: { sources: [], projectIds: [], fileIds: [] }, status: 'completed', output: 'ok',
    }).returning();
    await d.update(db.agentSchedules).set({ lastRunId: run!.id, lastRunAt: new Date() }).where(db.eq(db.agentSchedules.id, scheduleId));
    await tick(new Date());
    await tick(new Date());
    const notes = await d.select().from(db.notifications).where(db.and(db.eq(db.notifications.userId, userId), db.eq(db.notifications.kind, 'schedule.run_done')));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.link).toBe(`/agents/${run!.id}`);
    expect(notes[0]!.title).toContain('Morning sweep');
  });
});

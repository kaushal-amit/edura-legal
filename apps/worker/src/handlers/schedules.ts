import { CronExpressionParser } from 'cron-parser';
import { agentRuns, agentSchedules, and, eq, getDb, inArray, isNotNull, lte, notify, type NotificationRow } from '@edura/db';
import { channel, publish } from '@edura/queue';
import { agentScheduleMeta, autoApproveScheduledRun, featureEnabled, startScheduledAgentRun } from '@edura/ai';

// Phase 2 — owned by the Connectors agent (scheduled agents).
// No queue consumer.
// tick(): called about once a minute by main.ts (under a Redis lock, so only one worker runs it). Keep it fast;
//         enqueue jobs for heavy work. Throwing is logged and ignored.

type ScheduleRow = typeof agentSchedules.$inferSelect;

/** At most this many due schedules are fired per tick (the rest fire on the next one). */
const MAX_FIRES_PER_TICK = 50;
/** Only follow up (auto-approve / notify) on runs started in the last week. */
const FOLLOW_UP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Next fire time strictly after `from` for a 5-field cron in `timezone`; null if the expression is invalid. */
export function nextScheduleRun(cron: string, timezone: string, from: Date): Date | null {
  try {
    const fields = cron.trim().split(/\s+/);
    if (fields.length !== 5) return null;
    return CronExpressionParser.parse(fields.join(' '), { currentDate: from, tz: timezone }).next().toDate();
  } catch {
    return null;
  }
}

const publishFn = (uid: string, row: NotificationRow) => publish(channel.notifications(uid), { type: 'notification', notification: row });

async function fireDue(now: Date): Promise<void> {
  const db = getDb();
  const due = await db.select().from(agentSchedules)
    .where(and(eq(agentSchedules.enabled, true), isNotNull(agentSchedules.nextRunAt), lte(agentSchedules.nextRunAt, now)))
    .orderBy(agentSchedules.nextRunAt).limit(MAX_FIRES_PER_TICK);
  for (const s of due) {
    const next = nextScheduleRun(s.cron, s.timezone, now);
    // Claim the slot first (conditional on nextRunAt unchanged) so a slow tick can never double-fire.
    const claimed = await db.update(agentSchedules).set({ nextRunAt: next })
      .where(and(eq(agentSchedules.id, s.id), eq(agentSchedules.nextRunAt, s.nextRunAt!))).returning({ id: agentSchedules.id });
    if (!claimed.length) continue;
    if (!next) {
      await db.update(agentSchedules).set({ enabled: false, metadata: { ...agentScheduleMeta(s), lastError: 'Invalid cron expression' } }).where(eq(agentSchedules.id, s.id));
      continue;
    }
    // Phase 11 — B3: agent schedules are a preview feature; skip this slot while it is off for the owner.
    if (!(await featureEnabled(s.workspaceId, s.userId, 'agent_schedules'))) continue;
    try {
      const started = await startScheduledAgentRun(s, { now, nextRunAt: next, trigger: 'cron' });
      if (!started) {
        // Phase 11 — S1 (F3): the reason the owner's access check failed (stored by startScheduledAgentRun).
        const [fresh] = await db.select({ metadata: agentSchedules.metadata }).from(agentSchedules).where(eq(agentSchedules.id, s.id));
        const reason = (fresh && agentScheduleMeta(fresh).lastError) || 'You can no longer run agents in this workspace.';
        await notify({ workspaceId: s.workspaceId, userIds: [s.userId], kind: 'schedule.disabled', title: `Schedule "${s.name}" was turned off`, body: `${reason}`.slice(0, 300), link: '/agents/schedules' }, publishFn);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await db.update(agentSchedules).set({ metadata: { ...agentScheduleMeta(s), lastError: msg.slice(0, 500) } }).where(eq(agentSchedules.id, s.id));
      await notify({ workspaceId: s.workspaceId, userIds: [s.userId], kind: 'schedule.failed', title: `Scheduled agent "${s.name}" could not start`, body: msg.slice(0, 300), link: '/agents/schedules' }, publishFn);
    }
  }
}

/** Auto-approve planned runs and notify the owner of outcomes (each at most once per run / pause). */
async function followUp(now: Date): Promise<void> {
  const db = getDb();
  const rows = await db.select().from(agentSchedules).where(isNotNull(agentSchedules.lastRunId));
  const active = rows.filter((s) => s.lastRunAt && now.getTime() - new Date(s.lastRunAt).getTime() < FOLLOW_UP_WINDOW_MS);
  if (!active.length) return;
  const runIds = active.map((s) => s.lastRunId!);
  const runs = await db.select({ id: agentRuns.id, status: agentRuns.status, error: agentRuns.error, pendingQuestion: agentRuns.pendingQuestion })
    .from(agentRuns).where(inArray(agentRuns.id, runIds));
  const byId = new Map(runs.map((r) => [r.id, r]));

  for (const s of active) {
    const run = byId.get(s.lastRunId!);
    if (!run) continue;
    const meta = agentScheduleMeta(s);
    const link = `/agents/${run.id}`;
    const save = (patch: Record<string, unknown>) => db.update(agentSchedules).set({ metadata: { ...meta, ...patch } }).where(eq(agentSchedules.id, s.id));
    const base = { workspaceId: s.workspaceId, userIds: [s.userId], link };

    if (run.status === 'awaiting_approval' && meta.autoApproveRunId === run.id) {
      await autoApproveScheduledRun(run.id);
      await save({ autoApproveRunId: null });
      continue;
    }
    if ((run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') && meta.notifiedRunId !== run.id) {
      if (run.status === 'completed') await notify({ ...base, kind: 'schedule.run_done', title: `Scheduled agent "${s.name}" finished`, body: 'The deliverable is ready to review.' }, publishFn);
      else if (run.status === 'failed') await notify({ ...base, kind: 'schedule.run_failed', title: `Scheduled agent "${s.name}" failed`, body: (run.error ?? 'The run failed.').slice(0, 300) }, publishFn);
      await save({ notifiedRunId: run.id, autoApproveRunId: null });
      continue;
    }
    if (run.status === 'awaiting_input' || (run.status === 'awaiting_approval' && meta.autoApproveRunId !== run.id)) {
      const key = `${run.id}:${run.status}:${run.pendingQuestion?.questionId ?? ''}`;
      if (meta.attentionKey === key) continue;
      await notify({
        ...base, kind: 'schedule.needs_input',
        title: run.status === 'awaiting_approval' ? `Scheduled agent "${s.name}" has a plan to approve` : `Scheduled agent "${s.name}" needs your input`,
        body: run.pendingQuestion?.question?.slice(0, 300) ?? 'Open the run to review and approve the plan.',
      }, publishFn);
      await save({ attentionKey: key });
    }
  }
}

export async function tick(now: Date): Promise<void> {
  await fireDue(now);
  await followUp(now);
}

export type { ScheduleRow };

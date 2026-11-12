import { agentRuns, agentSchedules, and, eq, getDb, workflows } from '@edura/db';
import { channel, enqueueAgent, publish } from '@edura/queue';
import { audit } from '../context.js';
import { checkScheduleOwnerAccess } from './schedule-access.js';

type ScheduleRow = typeof agentSchedules.$inferSelect;

/** Fields kept in agent_schedules.metadata by the scheduler. */
export interface AgentScheduleMeta {
  inputs?: Record<string, string>;
  /** Run to auto-approve once it reaches awaiting_approval. */
  autoApproveRunId?: string | null;
  /** Last run whose outcome was notified (completed / failed / cancelled). */
  notifiedRunId?: string | null;
  /** Last "needs you" notification (`<runId>:<status>:<questionId>`), to notify once per pause. */
  attentionKey?: string | null;
  lastError?: string | null;
}

export function scheduleMeta(row: Pick<ScheduleRow, 'metadata'>): AgentScheduleMeta {
  return (row.metadata ?? {}) as AgentScheduleMeta;
}

/**
 * Start one run of a schedule, exactly like POST /agents/runs (or /workflows/:id/run when a workflow is set):
 * inserts the agent_runs row (status planning), enqueues `plan`, and records lastRunAt / lastRunId / nextRunAt.
 * Returns null (and disables the schedule, with metadata.lastError and a `schedule.access_lost` audit event) when
 * the owner may no longer run it (see checkScheduleOwnerAccess).
 */
export async function startScheduledAgentRun(schedule: ScheduleRow, a: { now: Date; nextRunAt: Date | null; trigger: 'cron' | 'manual'; ip?: string | null }): Promise<{ runId: string } | null> {
  const db = getDb();
  // Phase 11 — S1 (F3): the owner's CURRENT access, not the access they had when the schedule was saved: active,
  // still a member who runs agents, sources enabled, no ethical wall, and every project / file / table still readable.
  const access = await checkScheduleOwnerAccess(schedule);
  if (!access.ok) {
    const reason = access.reason ?? 'Owner can no longer run agents';
    await db.update(agentSchedules).set({
      enabled: false, nextRunAt: null, metadata: { ...scheduleMeta(schedule), lastError: reason },
    }).where(eq(agentSchedules.id, schedule.id));
    await audit({
      workspaceId: schedule.workspaceId, userId: schedule.userId, action: 'schedule.access_lost', resourceType: 'agent_schedule', resourceId: schedule.id,
      metadata: { reason, trigger: a.trigger },
    });
    return null;
  }
  let workflowId = schedule.workflowId;
  if (workflowId) {
    const [wf] = await db.select({ id: workflows.id, workspaceId: workflows.workspaceId }).from(workflows).where(eq(workflows.id, workflowId));
    if (!wf || (wf.workspaceId !== null && wf.workspaceId !== schedule.workspaceId)) workflowId = null;
  }
  const meta = scheduleMeta(schedule);
  const [run] = await db.insert(agentRuns).values({
    workspaceId: schedule.workspaceId, userId: schedule.userId, task: schedule.task, context: schedule.context,
    threadId: null, workflowId, inputs: meta.inputs ?? {}, status: 'planning',
  }).returning({ id: agentRuns.id });
  const runId = run!.id;
  await db.update(agentSchedules).set({
    lastRunAt: a.now, lastRunId: runId, nextRunAt: a.nextRunAt,
    metadata: { ...meta, autoApproveRunId: schedule.autoApprove ? runId : null, lastError: null },
  }).where(eq(agentSchedules.id, schedule.id));
  await enqueueAgent({ runId, action: 'plan' });
  await audit({
    workspaceId: schedule.workspaceId, userId: schedule.userId, action: 'schedule.run', resourceType: 'agent_schedule', resourceId: schedule.id,
    metadata: { runId, trigger: a.trigger, workflowId, autoApprove: schedule.autoApprove },
  });
  return { runId };
}

/**
 * Mirror of POST /agents/runs/:id/approve for a scheduled run: if the run is awaiting approval, move it to
 * running with its proposed plan (conditional update, so it happens once) and enqueue `execute`.
 */
export async function autoApproveScheduledRun(runId: string): Promise<boolean> {
  const db = getDb();
  const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, runId));
  if (!run || run.status !== 'awaiting_approval' || !run.plan?.length) return false;
  const plan = run.plan.map((s) => ({ id: s.id, title: s.title, kind: s.kind, status: 'pending' as const, ...(s.detail !== undefined ? { detail: s.detail } : {}) }));
  const updated = await db.update(agentRuns).set({ plan, status: 'running', updatedAt: new Date() })
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, 'awaiting_approval'))).returning({ id: agentRuns.id });
  if (!updated.length) return false;
  await enqueueAgent({ runId, action: 'execute' });
  await publish(channel.agent(runId), { type: 'agent.status', runId, status: 'running' }).catch(() => undefined);
  await audit({
    workspaceId: run.workspaceId, userId: run.userId, action: 'agent.approve', resourceType: 'agent_run', resourceId: runId,
    metadata: { steps: plan.length, auto: true, via: 'schedule' },
  });
  return true;
}

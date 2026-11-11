import {
  agentRuns, and, eq, getDb, gt, inArray, isNotNull, isNull, lte, matters, ne, notify, sql, tasks, type NotificationRow,
} from '@edura/db';
import { channel, publish } from '@edura/queue';

/** Publishes a notification row live on the recipient's channel (payload per the Phase 2 contract). */
export const publishMatterNotification = (userId: string, row: NotificationRow): Promise<void> =>
  publish(channel.notifications(userId), { type: 'notification', notification: row });

export const matterTaskLink = (matterId: string, taskId: string): string => `/matters/${matterId}?task=${taskId}`;

const TERMINAL = ['completed', 'failed', 'cancelled'] as const;

/** The status an agent task moves to when its run ends. */
export function agentTaskOutcome(runStatus: string, reviewGate: boolean): 'in_review' | 'done' | 'blocked' | null {
  if (runStatus === 'completed') return reviewGate ? 'in_review' : 'done';
  if (runStatus === 'failed' || runStatus === 'cancelled') return 'blocked';
  return null;
}

/**
 * Syncs agent tasks whose run has finished: completed → in_review (review gate) or done; failed/cancelled → blocked.
 * Idempotent (conditional update on the task's current status and run). Notifies the reviewer / run starter.
 * Returns the ids of the tasks it changed.
 */
export async function syncMatterAgentTasks(opts: { taskIds?: string[]; limit?: number } = {}): Promise<string[]> {
  const db = getDb();
  if (opts.taskIds && opts.taskIds.length === 0) return [];
  const conds = [
    inArray(tasks.status, ['todo', 'in_progress']),
    isNotNull(tasks.agentRunId),
    inArray(agentRuns.status, [...TERMINAL]),
  ];
  if (opts.taskIds) conds.push(inArray(tasks.id, opts.taskIds));
  const rows = await db.select({
    id: tasks.id, workspaceId: tasks.workspaceId, matterId: tasks.matterId, title: tasks.title,
    reviewGate: tasks.reviewGate, reviewerId: tasks.reviewerId, createdBy: tasks.createdBy, agentRunId: tasks.agentRunId,
    runStatus: agentRuns.status, runUserId: agentRuns.userId, runError: agentRuns.error, matterName: matters.name,
  }).from(tasks)
    .innerJoin(agentRuns, eq(agentRuns.id, tasks.agentRunId))
    .innerJoin(matters, eq(matters.id, tasks.matterId))
    .where(and(...conds))
    .limit(opts.limit ?? 200);

  const changed: string[] = [];
  for (const r of rows) {
    const next = agentTaskOutcome(r.runStatus, r.reviewGate);
    if (!next || !r.agentRunId) continue;
    const meta = { syncedRunId: r.agentRunId, agentOutcome: r.runStatus, syncedAt: new Date().toISOString() };
    const updated = await db.update(tasks).set({
      status: next,
      ...(next === 'in_review' ? { reviewStatus: 'pending' as const } : {}),
      metadata: sql`${tasks.metadata} || ${JSON.stringify(meta)}::jsonb`,
      updatedAt: new Date(),
    }).where(and(eq(tasks.id, r.id), eq(tasks.agentRunId, r.agentRunId), inArray(tasks.status, ['todo', 'in_progress'])))
      .returning({ id: tasks.id });
    if (!updated.length) continue;
    changed.push(r.id);
    const link = matterTaskLink(r.matterId, r.id);
    try {
      if (next === 'in_review') {
        await notify({
          workspaceId: r.workspaceId, userIds: [r.reviewerId ?? r.createdBy], kind: 'task.review_requested',
          title: `Review requested: ${r.title}`, body: `The agent finished this task in ${r.matterName}. Review the output and approve it or request changes.`, link,
        }, publishMatterNotification);
      } else if (next === 'done') {
        await notify({
          workspaceId: r.workspaceId, userIds: [r.runUserId], kind: 'task.completed',
          title: `Agent task done: ${r.title}`, body: `The agent run for this task in ${r.matterName} completed.`, link,
        }, publishMatterNotification);
      } else {
        await notify({
          workspaceId: r.workspaceId, userIds: [r.runUserId, r.createdBy], kind: 'task.blocked',
          title: `Agent task ${r.runStatus}: ${r.title}`, body: r.runError ? r.runError.slice(0, 500) : `The agent run for this task in ${r.matterName} did not complete.`, link,
        }, publishMatterNotification);
      }
    } catch (err) {
      console.warn('[matters] notify failed:', err instanceof Error ? err.message : err);
    }
  }
  return changed;
}

/** Recipient of a due-date reminder: the assignee, else the reviewer, else whoever created the task. */
export function reminderRecipient(t: { assigneeUserId: string | null; reviewerId: string | null; createdBy: string }): string {
  return t.assigneeUserId ?? t.reviewerId ?? t.createdBy;
}

/**
 * Sends one reminder per task the day before it is due (due within the next 24h, not done).
 * Records `tasks.metadata.reminded` so it is sent only once. Returns the reminded task ids.
 */
export async function sendMatterDueReminders(now: Date = new Date()): Promise<string[]> {
  const db = getDb();
  const horizon = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const rows = await db.select({
    id: tasks.id, workspaceId: tasks.workspaceId, matterId: tasks.matterId, title: tasks.title, dueDate: tasks.dueDate,
    assigneeUserId: tasks.assigneeUserId, reviewerId: tasks.reviewerId, createdBy: tasks.createdBy, matterName: matters.name,
  }).from(tasks)
    .innerJoin(matters, eq(matters.id, tasks.matterId))
    .where(and(
      isNotNull(tasks.dueDate), gt(tasks.dueDate, now), lte(tasks.dueDate, horizon), ne(tasks.status, 'done'),
      isNull(sql`${tasks.metadata}->>'reminded'`), eq(matters.status, 'open'),
    ))
    .limit(500);
  const sent: string[] = [];
  for (const r of rows) {
    const claimed = await db.update(tasks)
      .set({ metadata: sql`${tasks.metadata} || ${JSON.stringify({ reminded: now.toISOString() })}::jsonb` })
      .where(and(eq(tasks.id, r.id), isNull(sql`${tasks.metadata}->>'reminded'`)))
      .returning({ id: tasks.id });
    if (!claimed.length) continue;
    sent.push(r.id);
    try {
      await notify({
        workspaceId: r.workspaceId, userIds: [reminderRecipient(r)], kind: 'task.due',
        title: `Due soon: ${r.title}`,
        body: `${r.matterName}: due ${r.dueDate!.toISOString().slice(0, 10)}.`,
        link: matterTaskLink(r.matterId, r.id),
      }, publishMatterNotification);
    } catch (err) {
      console.warn('[matters] reminder notify failed:', err instanceof Error ? err.message : err);
    }
  }
  return sent;
}

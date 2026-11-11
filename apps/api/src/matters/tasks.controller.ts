import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Patch, Post,
} from '@nestjs/common';
import type { z } from 'zod';
import { agentRuns, and, comments, eq, getDb, matterPhases, matters, sql, tasks, type workflows } from '@edura/db';
import { enqueueAgent } from '@edura/queue';
import {
  ReviewMatterTaskSchema, RunMatterTaskSchema, UpdateMatterTaskSchema, type MatterTaskDTO, type QueryContext,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { sendNotification } from '../notifications/notifier.js';
import { parseDueDate } from './matters.controller.js';
import { gateViolation, MattersService, type MatterRow, type TaskRow } from './matters.service.js';

const ACTIVE_RUN = ['planning', 'awaiting_approval', 'running', 'awaiting_input'];

/** The brief an agent task runs with: matter facts + task instructions. */
export function agentTaskBrief(matter: Pick<MatterRow, 'name' | 'clientName' | 'matterNumber' | 'description'>, task: Pick<TaskRow, 'title' | 'description'>, extra?: string): string {
  const lines = [
    `Matter: ${matter.name}${matter.matterNumber ? ` (${matter.matterNumber})` : ''}${matter.clientName ? `, client: ${matter.clientName}` : ''}.`,
    matter.description ? `Matter background: ${matter.description}` : '',
    `Task: ${task.title}.${task.description ? ` ${task.description}` : ''}`,
    extra?.trim() ? `Additional instructions: ${extra.trim()}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

@Controller('tasks')
export class TasksController {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly svc: MattersService,
  ) {}

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<MatterTaskDTO> {
    let { task, matter, permission } = await this.svc.task(auth, id);
    if (task.agentRunId && (task.status === 'todo' || task.status === 'in_progress')) {
      try {
        const changed = await ai().syncMatterAgentTasks({ taskIds: [task.id] });
        if (changed.length) ({ task, matter, permission } = await this.svc.task(auth, id));
      } catch { /* the worker tick catches up */ }
    }
    return this.svc.taskDTO(auth, task, matter, permission);
  }

  @Patch(':id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateMatterTaskSchema) body: z.infer<typeof UpdateMatterTaskSchema>): Promise<MatterTaskDTO> {
    const { task, matter, permission, flags } = await this.svc.task(auth, id);
    const keys = (Object.keys(body) as Array<keyof typeof body>).filter((k) => body[k] !== undefined);
    if (!keys.length) throw new BadRequestException('Nothing to update');
    if (!flags.canUpdateStatus) throw new ForbiddenException('You do not have edit access to this matter');
    if (!flags.canEdit && keys.some((k) => k !== 'status')) throw new ForbiddenException('You can only change the status of tasks assigned to you');

    const db = getDb();
    const patch: Partial<typeof tasks.$inferInsert> = { updatedAt: new Date() };
    const meta: Record<string, unknown> = { ...(task.metadata ?? {}) };

    if (body.title !== undefined) patch.title = body.title.trim();
    if (body.description !== undefined) patch.description = body.description;
    if (body.ordinal !== undefined) patch.ordinal = body.ordinal;
    if (body.phaseId !== undefined) {
      if (body.phaseId) {
        const [ph] = await db.select({ id: matterPhases.id }).from(matterPhases).where(and(eq(matterPhases.id, body.phaseId), eq(matterPhases.matterId, matter.id))).limit(1);
        if (!ph) throw new BadRequestException('That phase is not part of this matter');
      }
      patch.phaseId = body.phaseId;
    }

    // Assignee / reviewer
    const assigneeType = body.assigneeType ?? task.assigneeType;
    let assigneeUserId = body.assigneeUserId !== undefined ? body.assigneeUserId : (body.assigneeType && body.assigneeType !== task.assigneeType ? null : task.assigneeUserId);
    if (assigneeType === 'agent') assigneeUserId = null;
    const reviewerId = body.reviewerId !== undefined ? body.reviewerId : task.reviewerId;
    if (assigneeType !== task.assigneeType || assigneeUserId !== task.assigneeUserId || reviewerId !== task.reviewerId) {
      await this.svc.validatePeople(auth, matter.id, {
        assigneeType,
        assigneeUserId: assigneeUserId !== task.assigneeUserId || assigneeType !== task.assigneeType ? assigneeUserId : null,
        reviewerId: reviewerId !== task.reviewerId ? reviewerId : null,
      });
      patch.assigneeType = assigneeType;
      patch.assigneeUserId = assigneeUserId;
      patch.reviewerId = reviewerId;
    }
    if (assigneeType !== 'agent') {
      if (body.workflowId) throw new BadRequestException('Only agent tasks run workflows');
      if (task.workflowId) patch.workflowId = null;
    } else if (body.workflowId !== undefined) {
      if (body.workflowId) await this.access.workflow(auth, body.workflowId, 'view');
      patch.workflowId = body.workflowId;
    }
    if (body.reviewGate !== undefined) patch.reviewGate = body.reviewGate;
    if (body.dueDate !== undefined) {
      patch.dueDate = parseDueDate(body.dueDate);
      if ((patch.dueDate?.getTime() ?? null) !== (task.dueDate?.getTime() ?? null)) delete meta.reminded;
    }

    // Status + review gate
    let reviewRequested = false;
    if (body.status !== undefined && body.status !== task.status) {
      const gated = { ...task, reviewGate: patch.reviewGate ?? task.reviewGate };
      const violation = gateViolation(gated, body.status);
      if (violation) throw new ConflictException(violation);
      patch.status = body.status;
      if (body.status === 'in_review') { patch.reviewStatus = 'pending'; reviewRequested = true; }
      else if (task.status === 'done' || task.status === 'in_review') patch.reviewStatus = task.reviewStatus === 'changes_requested' ? 'changes_requested' : null;
    }
    patch.metadata = meta;

    const [updated] = await db.update(tasks).set(patch).where(eq(tasks.id, task.id)).returning();
    const t = updated!;
    await db.update(matters).set({ updatedAt: new Date() }).where(eq(matters.id, matter.id));
    await this.audit.log(auth, 'task.update', { type: 'task', id }, { matterId: matter.id, fields: keys, status: body.status });

    const link = `/matters/${matter.id}?task=${t.id}`;
    if (t.assigneeUserId && t.assigneeUserId !== task.assigneeUserId) {
      await this.audit.log(auth, 'task.assign', { type: 'task', id }, { matterId: matter.id, assigneeUserId: t.assigneeUserId });
      await sendNotification({
        workspaceId: auth.workspace.id, userIds: [t.assigneeUserId], kind: 'task.assigned',
        title: `Assigned to you: ${t.title}`, body: `${auth.user.name} assigned you a task in ${matter.name}.`, link,
      }, { exclude: auth.user.id });
    }
    if (reviewRequested) {
      await sendNotification({
        workspaceId: auth.workspace.id, userIds: [t.reviewerId ?? matter.ownerId], kind: 'task.review_requested',
        title: `Review requested: ${t.title}`, body: `${auth.user.name} sent a task in ${matter.name} for your review.`, link,
      }, { exclude: auth.user.id });
    }
    return this.svc.taskDTO(auth, t, matter, permission);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { task, matter, flags } = await this.svc.task(auth, id);
    if (!flags.canEdit) throw new ForbiddenException('You do not have edit access to this matter');
    const db = getDb();
    await db.delete(comments).where(and(eq(comments.resourceType, 'task'), eq(comments.resourceId, id)));
    await db.delete(tasks).where(eq(tasks.id, id));
    await db.update(matters).set({ updatedAt: new Date() }).where(eq(matters.id, matter.id));
    await this.audit.log(auth, 'task.delete', { type: 'task', id }, { matterId: matter.id, title: task.title });
  }

  /**
   * Starts the agent for an agent task: inserts an agent_run (like POST /workflows/:id/run or /agents/runs) with the
   * matter's project as context, enqueues `plan`, and links the run to the task.
   */
  @Post(':id/run')
  async run(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(RunMatterTaskSchema) body: z.infer<typeof RunMatterTaskSchema>): Promise<{ runId: string; task: MatterTaskDTO }> {
    const { task, matter, permission, flags } = await this.svc.task(auth, id);
    if (task.assigneeType !== 'agent') throw new BadRequestException('Only agent tasks can be run');
    if (!flags.canRun) throw new ForbiddenException('You do not have edit access to this matter');
    if (task.status === 'done') throw new ConflictException('This task is already done');
    const db = getDb();
    if (task.agentRunId) {
      const [prev] = await db.select({ status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, task.agentRunId)).limit(1);
      if (prev && ACTIVE_RUN.includes(prev.status)) throw new ConflictException('An agent run for this task is already in progress');
    }
    let workflow: typeof workflows.$inferSelect | null = null;
    if (task.workflowId) {
      workflow = (await this.access.workflow(auth, task.workflowId, 'view').catch(() => {
        throw new BadRequestException('The workflow for this task is no longer available');
      })).workflow;
    }
    const projectIds: string[] = [];
    if (matter.projectId && await this.access.project(auth, matter.projectId, 'view').then(() => true, () => false)) projectIds.push(matter.projectId);
    const context: QueryContext = { sources: [], projectIds, fileIds: [] };
    const brief = agentTaskBrief(matter, task, body.instructions);
    // Text inputs of the workflow are answered with the matter brief so the plan does not stall on them.
    const inputs: Record<string, string> = {};
    for (const step of workflow?.definition.steps ?? []) {
      if (step.type === 'input' && step.accept !== 'files') inputs[step.id] = brief;
    }
    const runTask = workflow
      ? `${workflow.name}${workflow.description ? `: ${workflow.description}` : ''}\n\n${brief}`
      : brief;
    const [run] = await db.insert(agentRuns).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, workflowId: workflow?.id ?? null, task: runTask, context, inputs, status: 'planning',
    }).returning({ id: agentRuns.id });
    const runId = run!.id;
    const [t] = await db.update(tasks).set({
      agentRunId: runId, status: 'in_progress', reviewStatus: null, updatedAt: new Date(),
      metadata: sql`${tasks.metadata} || ${JSON.stringify({ runStartedBy: auth.user.id, runStartedAt: new Date().toISOString() })}::jsonb`,
    }).where(eq(tasks.id, task.id)).returning();
    await enqueueAgent({ runId, action: 'plan' });
    await this.audit.log(auth, workflow ? 'workflow.run' : 'agent.plan', workflow ? { type: 'workflow', id: workflow.id } : { type: 'agent_run', id: runId }, { runId, taskId: task.id, matterId: matter.id });
    await this.audit.log(auth, 'task.update', { type: 'task', id }, { op: 'run', runId, matterId: matter.id });
    return { runId, task: await this.svc.taskDTO(auth, t!, matter, permission) };
  }

  /** Reviewer decision on a task in review: approve → done, changes → in_progress. Notifies the assignee. */
  @Post(':id/review')
  @HttpCode(200)
  async review(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(ReviewMatterTaskSchema) body: z.infer<typeof ReviewMatterTaskSchema>): Promise<MatterTaskDTO> {
    const { task, matter, permission, flags } = await this.svc.task(auth, id);
    if (task.status !== 'in_review') throw new ConflictException('This task is not waiting for review');
    if (!flags.canReview) throw new ForbiddenException(task.reviewerId ? 'Only the assigned reviewer can review this task' : 'Only the matter owner or an admin can review this task');
    const approve = body.decision === 'approve';
    const note = body.note?.trim() || null;
    const db = getDb();
    const meta = { reviewNote: note, reviewedBy: auth.user.id, reviewedAt: new Date().toISOString(), reviewDecision: body.decision };
    const [t] = await db.update(tasks).set({
      status: approve ? 'done' : 'in_progress',
      reviewStatus: approve ? 'approved' : 'changes_requested',
      reviewerId: task.reviewerId ?? auth.user.id,
      metadata: sql`${tasks.metadata} || ${JSON.stringify(meta)}::jsonb`,
      updatedAt: new Date(),
    }).where(and(eq(tasks.id, id), eq(tasks.status, 'in_review'))).returning();
    if (!t) throw new ConflictException('This task is not waiting for review');
    if (note) {
      await db.insert(comments).values({
        workspaceId: auth.workspace.id, resourceType: 'task', resourceId: id, authorId: auth.user.id,
        body: `${approve ? 'Approved' : 'Changes requested'}: ${note}`,
      });
    }
    await db.update(matters).set({ updatedAt: new Date() }).where(eq(matters.id, matter.id));
    await this.audit.log(auth, 'task.review', { type: 'task', id }, { matterId: matter.id, decision: body.decision });
    const runStarter = typeof task.metadata?.runStartedBy === 'string' ? task.metadata.runStartedBy : null;
    const recipients = [task.assigneeUserId, task.assigneeType === 'agent' ? runStarter ?? task.createdBy : null].filter((x): x is string => !!x);
    await sendNotification({
      workspaceId: auth.workspace.id, userIds: recipients, kind: 'task.reviewed',
      title: `${approve ? 'Approved' : 'Changes requested'}: ${t.title}`,
      body: note ?? `${auth.user.name} ${approve ? 'approved' : 'requested changes to'} this task in ${matter.name}.`,
      link: `/matters/${matter.id}?task=${id}`,
    }, { exclude: auth.user.id });
    return this.svc.taskDTO(auth, t, matter, permission);
  }
}

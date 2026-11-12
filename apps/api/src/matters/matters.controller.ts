import { BadGatewayException, HttpException,
  BadRequestException, Controller, Delete, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  and, asc, comments, contracts, desc, eq, getDb, ilike, inArray, isNull, matterPhases, matters, matterTemplates, ne, or,
  projects, shares, sql, tasks, workflows, type MatterTemplateDefinition,
} from '@edura/db';
import {
  CreateMatterPhaseSchema, CreateMatterSchema, CreateMatterTaskSchema, CreateMatterTemplateSchema, DraftMatterPlanSchema,
  MatterListQuerySchema, SaveMatterAsTemplateSchema, UpdateMatterPhaseSchema, UpdateMatterSchema, encodeListCursor,
  type MatterContractDTO, type MatterDetailDTO, type MatterPhaseDTO, type MatterPlanDraftDTO, type MatterSummaryDTO,
  type MatterTaskDTO, type MatterTemplateDTO, type MatterTemplateDefinitionInput,
} from '@edura/shared';
import { AccessService, assertUuid, type Permission } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { sendNotification } from '../notifications/notifier.js';
import { MattersService, type TaskRow } from './matters.service.js';
import { afterCursor, isoMicros } from '../projects/list-cursor.js'; // Phase 11 — J

const DAY_MS = 24 * 60 * 60 * 1000;

/** 'YYYY-MM-DD' → noon UTC that day (stable across time zones); full ISO strings as given. */
export function parseDueDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number) as [number, number, number];
    return new Date(Date.UTC(y, m - 1, d, 12));
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new BadRequestException('Invalid due date');
  return d;
}

/** Due date `offset` days after `start`, at noon UTC. */
export function dueFromOffset(start: Date, offset: number | undefined): Date | null {
  if (offset === undefined || offset === null) return null;
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + offset, 12));
}

/** Gives every phase/task a stable id. */
export function withIds(def: MatterTemplateDefinitionInput): MatterTemplateDefinition {
  let n = 0;
  return {
    phases: def.phases.map((p, i) => ({
      id: p.id || `p${i + 1}`,
      title: p.title.trim(),
      tasks: p.tasks.map((t) => {
        n++;
        return {
          id: t.id || `t${n}`, title: t.title.trim(), assigneeType: t.assigneeType,
          ...(t.description ? { description: t.description } : {}),
          ...(t.assigneeType === 'agent' && t.workflowName ? { workflowName: t.workflowName } : {}),
          ...(t.reviewGate ? { reviewGate: true } : {}),
          ...(t.dueOffsetDays !== undefined ? { dueOffsetDays: t.dueOffsetDays } : {}),
        };
      }),
    })),
  };
}

export function toTemplateDTO(t: typeof matterTemplates.$inferSelect): MatterTemplateDTO {
  const all = t.definition.phases.flatMap((p) => p.tasks);
  return {
    id: t.id, name: t.name, description: t.description, practiceArea: t.practiceArea, system: t.workspaceId === null,
    ownerId: t.ownerId, definition: t.definition as MatterTemplateDTO['definition'],
    phaseCount: t.definition.phases.length, taskCount: all.length, agentTaskCount: all.filter((x) => x.assigneeType === 'agent').length,
    createdAt: t.createdAt.toISOString(),
  };
}

function noGuests(auth: AuthContext, what: string): void {
  if (auth.role === 'guest') throw new ForbiddenException(`Guests cannot ${what}`);
}

@Controller()
export class MattersController {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly svc: MattersService,
  ) {}

  // ───────────────────────── Matters ─────────────────────────

  /** Matters the caller can access (owner, admin, share, space grant, or task assignee). */
  @Get('matters')
  async list(
    @Auth() auth: AuthContext, @ZQuery(MatterListQuerySchema) q: z.infer<typeof MatterListQuerySchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MatterSummaryDTO[]> {
    const conds = [eq(matters.workspaceId, auth.workspace.id)];
    if (q.status) conds.push(eq(matters.status, q.status));
    if (q.client?.trim()) conds.push(ilike(matters.clientName, q.client.trim()));
    if (q.q?.trim()) {
      const like = `%${q.q.trim().replace(/[%_\\]/g, (c) => '\\' + c)}%`;
      conds.push(or(ilike(matters.name, like), ilike(matters.clientName, like), ilike(matters.matterNumber, like))!);
    }
    // Phase 11 — J (F11): visibility filtered in SQL, so the limit counts matters the caller can see; keyset paging.
    const vis = await this.svc.visibleMatters(auth);
    const rows = await getDb().select({ m: matters, at: isoMicros(matters.updatedAt) }).from(matters)
      .where(and(...conds, vis.where, afterCursor(matters.updatedAt, matters.id, q.cursor)))
      .orderBy(desc(matters.updatedAt), desc(matters.id)).limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    if (rows.length > q.limit && last) res.setHeader('X-Next-Cursor', encodeListCursor(last.at, last.m.id));
    return this.svc.summaries(page.map(({ m }) => ({ matter: m, permission: vis.permission(m) })));
  }

  @Post('matters')
  async create(@Auth() auth: AuthContext, @ZBody(CreateMatterSchema) body: z.infer<typeof CreateMatterSchema>): Promise<MatterDetailDTO> {
    noGuests(auth, 'create matters');
    const db = getDb();
    let definition: MatterTemplateDefinition | null = null;
    let templateId: string | null = null;
    if (body.templateId) {
      const [tpl] = await db.select().from(matterTemplates).where(and(
        eq(matterTemplates.id, body.templateId),
        or(isNull(matterTemplates.workspaceId), eq(matterTemplates.workspaceId, auth.workspace.id)),
      )).limit(1);
      if (!tpl) throw new NotFoundException('Template not found');
      definition = tpl.definition;
      templateId = tpl.id;
    } else if (body.plan) {
      definition = withIds(body.plan);
    }

    let projectId: string | null = null;
    if (body.projectId) {
      await this.access.project(auth, body.projectId, 'view');
      projectId = body.projectId;
    } else if (body.createProject) {
      const [p] = await db.insert(projects).values({
        workspaceId: auth.workspace.id, ownerId: auth.user.id,
        name: body.matterNumber ? `${body.name.trim()} (${body.matterNumber.trim()})` : body.name.trim(),
        description: `Documents for the matter "${body.name.trim()}"${body.clientName ? ` (client: ${body.clientName})` : ''}.`,
      }).returning();
      projectId = p!.id;
      await this.audit.log(auth, 'project.create', { type: 'project', id: p!.id }, { name: p!.name, via: 'matter' });
    }

    const [matter] = await db.insert(matters).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name.trim(), clientName: body.clientName.trim(),
      matterNumber: body.matterNumber?.trim() || null, description: body.description, templateId, projectId,
    }).returning();
    const m = matter!;

    const phasesDef = definition?.phases.length ? definition.phases : [{ id: 'general', title: 'General', tasks: [] }];
    const phaseRows = await db.insert(matterPhases).values(phasesDef.map((p, i) => ({
      matterId: m.id, ordinal: i, title: p.title, status: i === 0 ? 'active' as const : 'not_started' as const,
    }))).returning();

    // Resolve workflow names (workspace workflows win over system ones with the same name).
    const names = [...new Set(phasesDef.flatMap((p) => p.tasks).map((t) => t.workflowName?.toLowerCase()).filter((x): x is string => !!x))];
    const wfByName = new Map<string, string>();
    if (names.length) {
      const wfs = await db.select({ id: workflows.id, name: workflows.name, workspaceId: workflows.workspaceId }).from(workflows)
        .where(and(or(isNull(workflows.workspaceId), eq(workflows.workspaceId, auth.workspace.id)), inArray(sql`lower(${workflows.name})`, names)));
      for (const w of wfs.sort((a, b) => (a.workspaceId ? 1 : 0) - (b.workspaceId ? 1 : 0))) wfByName.set(w.name.toLowerCase(), w.id);
    }
    const start = body.startDate ? new Date(body.startDate) : new Date();
    const taskValues = phasesDef.flatMap((p, pi) => p.tasks.map((t, ti) => ({
      workspaceId: auth.workspace.id, matterId: m.id, phaseId: phaseRows[pi]!.id, ordinal: ti,
      title: t.title, description: t.description ?? '', assigneeType: t.assigneeType,
      assigneeUserId: t.assigneeType === 'user' ? auth.user.id : null,
      workflowId: t.assigneeType === 'agent' && t.workflowName ? wfByName.get(t.workflowName.toLowerCase()) ?? null : null,
      reviewGate: !!t.reviewGate, reviewerId: t.reviewGate ? auth.user.id : null,
      dueDate: dueFromOffset(start, t.dueOffsetDays), createdBy: auth.user.id,
      metadata: { templateTaskId: t.id, ...(t.workflowName ? { workflowName: t.workflowName } : {}) },
    })));
    if (taskValues.length) await db.insert(tasks).values(taskValues);

    await this.audit.log(auth, 'matter.create', { type: 'matter', id: m.id }, {
      name: m.name, templateId, fromPlan: !templateId && !!body.plan, tasks: taskValues.length, projectId,
    });
    return this.svc.detail(auth, m, 'owner');
  }

  @Post('matters/draft-plan')
  @HttpCode(200)
  async draftPlan(@Auth() auth: AuthContext, @ZBody(DraftMatterPlanSchema) body: z.infer<typeof DraftMatterPlanSchema>): Promise<MatterPlanDraftDTO> {
    noGuests(auth, 'draft matter plans');
    const wfs = await getDb().select({ name: workflows.name }).from(workflows).where(or(
      isNull(workflows.workspaceId),
      and(eq(workflows.workspaceId, auth.workspace.id), eq(workflows.published, true)),
    ));
    try {
      return await ai().draftMatterPlan({
        description: body.description, practiceArea: body.practiceArea, workspaceId: auth.workspace.id, userId: auth.user.id,
        workflowNames: [...new Set(wfs.map((w) => w.name))],
      });
    } catch (err) {
      // Policy and usage-limit refusals keep their own status (422 / 429); a failed model call is an upstream
      // problem (502), not a bad request.
      const status = (err as { status?: unknown }).status;
      if (typeof status === 'number' && status >= 400 && status < 500) throw new HttpException((err as Error).message, status);
      throw new BadGatewayException('Could not draft a plan right now. Please try again.');
    }
  }

  @Get('matters/:id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<MatterDetailDTO> {
    const { matter, permission } = await this.svc.matter(auth, id, 'view');
    // Pick up finished agent runs immediately instead of waiting for the worker tick.
    await this.syncAgentTasks(matter.id);
    return this.svc.detail(auth, matter, permission);
  }

  @Patch('matters/:id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateMatterSchema) body: z.infer<typeof UpdateMatterSchema>): Promise<MatterDetailDTO> {
    const { matter, permission } = await this.svc.matter(auth, id, 'edit');
    const patch: Partial<typeof matters.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.clientName !== undefined) patch.clientName = body.clientName.trim();
    if (body.matterNumber !== undefined) patch.matterNumber = body.matterNumber?.trim() || null;
    if (body.description !== undefined) patch.description = body.description;
    if (body.status !== undefined) patch.status = body.status;
    if (body.projectId !== undefined) {
      if (body.projectId) await this.access.project(auth, body.projectId, 'view');
      patch.projectId = body.projectId;
    }
    const [m] = await getDb().update(matters).set(patch).where(eq(matters.id, matter.id)).returning();
    await this.audit.log(auth, 'matter.update', { type: 'matter', id }, { fields: Object.keys(body), status: body.status });
    return this.svc.detail(auth, m!, permission);
  }

  @Delete('matters/:id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { matter } = await this.svc.matter(auth, id, 'owner');
    const db = getDb();
    const taskIds = (await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.matterId, id))).map((t) => t.id);
    if (taskIds.length) await db.delete(comments).where(and(eq(comments.resourceType, 'task'), inArray(comments.resourceId, taskIds)));
    await db.delete(comments).where(and(eq(comments.resourceType, 'matter'), eq(comments.resourceId, id)));
    await db.delete(shares).where(and(eq(shares.resourceType, 'matter'), eq(shares.resourceId, id)));
    await db.delete(matters).where(eq(matters.id, id));
    await this.audit.log(auth, 'matter.delete', { type: 'matter', id }, { name: matter.name, tasks: taskIds.length });
  }

  /** Contracts linked to this matter that the caller can open. */
  @Get('matters/:id/contracts')
  async contracts(@Auth() auth: AuthContext, @Param('id') id: string): Promise<MatterContractDTO[]> {
    await this.svc.matter(auth, id, 'view');
    const rows = await getDb().select().from(contracts)
      .where(and(eq(contracts.workspaceId, auth.workspace.id), eq(contracts.matterId, id)))
      .orderBy(desc(contracts.updatedAt));
    const out: MatterContractDTO[] = [];
    for (const c of rows) {
      if (!(await this.access.permissionFor(auth, 'contract', c.id, c.ownerId))) continue;
      out.push({ id: c.id, title: c.title, counterparty: c.counterparty, contractType: c.contractType, status: c.status, updatedAt: c.updatedAt.toISOString() });
    }
    return out;
  }

  // ───────────────────────── Phases ─────────────────────────

  @Post('matters/:id/phases')
  async addPhase(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateMatterPhaseSchema) body: z.infer<typeof CreateMatterPhaseSchema>): Promise<MatterPhaseDTO> {
    await this.svc.matter(auth, id, 'edit');
    const db = getDb();
    const [agg] = await db.select({ max: sql<number | null>`max(${matterPhases.ordinal})` }).from(matterPhases).where(eq(matterPhases.matterId, id));
    const [p] = await db.insert(matterPhases).values({ matterId: id, ordinal: (agg?.max ?? -1) + 1, title: body.title.trim() }).returning();
    await this.touch(id);
    await this.audit.log(auth, 'matter.update', { type: 'matter', id }, { op: 'phase.create', phaseId: p!.id, title: p!.title });
    return { id: p!.id, ordinal: p!.ordinal, title: p!.title, status: p!.status };
  }

  @Patch('matters/:id/phases/:phaseId')
  async updatePhase(
    @Auth() auth: AuthContext, @Param('id') id: string, @Param('phaseId') phaseId: string,
    @ZBody(UpdateMatterPhaseSchema) body: z.infer<typeof UpdateMatterPhaseSchema>,
  ): Promise<MatterPhaseDTO> {
    await this.svc.matter(auth, id, 'edit');
    assertUuid(phaseId, 'Phase');
    const patch: Partial<typeof matterPhases.$inferInsert> = {};
    if (body.title !== undefined) patch.title = body.title.trim();
    if (body.status !== undefined) patch.status = body.status;
    if (body.ordinal !== undefined) patch.ordinal = body.ordinal;
    if (!Object.keys(patch).length) throw new BadRequestException('Nothing to update');
    const [p] = await getDb().update(matterPhases).set(patch).where(and(eq(matterPhases.id, phaseId), eq(matterPhases.matterId, id))).returning();
    if (!p) throw new NotFoundException('Phase not found');
    await this.touch(id);
    await this.audit.log(auth, 'matter.update', { type: 'matter', id }, { op: 'phase.update', phaseId, fields: Object.keys(patch) });
    return { id: p.id, ordinal: p.ordinal, title: p.title, status: p.status };
  }

  @Delete('matters/:id/phases/:phaseId')
  @HttpCode(204)
  async removePhase(@Auth() auth: AuthContext, @Param('id') id: string, @Param('phaseId') phaseId: string): Promise<void> {
    await this.svc.matter(auth, id, 'edit');
    assertUuid(phaseId, 'Phase');
    const deleted = await getDb().delete(matterPhases).where(and(eq(matterPhases.id, phaseId), eq(matterPhases.matterId, id))).returning({ id: matterPhases.id });
    if (!deleted.length) throw new NotFoundException('Phase not found');
    await this.touch(id);
    await this.audit.log(auth, 'matter.update', { type: 'matter', id }, { op: 'phase.delete', phaseId });
  }

  // ───────────────────────── Tasks (create) ─────────────────────────

  @Post('matters/:id/tasks')
  async addTask(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateMatterTaskSchema) body: z.infer<typeof CreateMatterTaskSchema>): Promise<MatterTaskDTO> {
    const { matter, permission } = await this.svc.matter(auth, id, 'edit');
    const db = getDb();
    if (body.phaseId) {
      const [ph] = await db.select({ id: matterPhases.id }).from(matterPhases).where(and(eq(matterPhases.id, body.phaseId), eq(matterPhases.matterId, id))).limit(1);
      if (!ph) throw new BadRequestException('That phase is not part of this matter');
    }
    const assigneeUserId = body.assigneeType === 'agent' ? null : body.assigneeUserId ?? null;
    await this.svc.validatePeople(auth, id, { assigneeType: body.assigneeType, assigneeUserId, reviewerId: body.reviewerId });
    if (body.workflowId) {
      if (body.assigneeType !== 'agent') throw new BadRequestException('Only agent tasks run workflows');
      await this.access.workflow(auth, body.workflowId, 'view');
    }
    const status = body.status ?? 'todo';
    if (status === 'done' && body.reviewGate) throw new BadRequestException('A gated task starts before review; it cannot be created as done');
    const [agg] = await db.select({ max: sql<number | null>`max(${tasks.ordinal})` }).from(tasks)
      .where(and(eq(tasks.matterId, id), body.phaseId ? eq(tasks.phaseId, body.phaseId) : isNull(tasks.phaseId)));
    const [t] = await db.insert(tasks).values({
      workspaceId: auth.workspace.id, matterId: id, phaseId: body.phaseId ?? null, ordinal: (agg?.max ?? -1) + 1,
      title: body.title.trim(), description: body.description, status, assigneeType: body.assigneeType, assigneeUserId,
      workflowId: body.assigneeType === 'agent' ? body.workflowId ?? null : null,
      reviewGate: body.reviewGate, reviewerId: body.reviewerId ?? null,
      reviewStatus: status === 'in_review' ? 'pending' : null,
      dueDate: parseDueDate(body.dueDate), createdBy: auth.user.id,
    }).returning();
    await this.touch(id);
    await this.audit.log(auth, 'task.create', { type: 'task', id: t!.id }, { matterId: id, assigneeType: t!.assigneeType, assigneeUserId });
    if (assigneeUserId && assigneeUserId !== auth.user.id) {
      await this.audit.log(auth, 'task.assign', { type: 'task', id: t!.id }, { matterId: id, assigneeUserId });
      await sendNotification({
        workspaceId: auth.workspace.id, userIds: [assigneeUserId], kind: 'task.assigned',
        title: `New task: ${t!.title}`, body: `${auth.user.name} assigned you a task in ${matter.name}.`, link: `/matters/${id}?task=${t!.id}`,
      }, { exclude: auth.user.id });
    }
    return this.svc.taskDTO(auth, t!, matter, permission);
  }

  // ───────────────────────── Templates ─────────────────────────

  @Get('matter-templates')
  async templates(@Auth() auth: AuthContext): Promise<MatterTemplateDTO[]> {
    const rows = await getDb().select().from(matterTemplates)
      .where(or(isNull(matterTemplates.workspaceId), eq(matterTemplates.workspaceId, auth.workspace.id)))
      .orderBy(asc(matterTemplates.practiceArea), asc(matterTemplates.name));
    // System templates first, then the workspace's own.
    return rows.sort((a, b) => (a.workspaceId ? 1 : 0) - (b.workspaceId ? 1 : 0)).map(toTemplateDTO);
  }

  @Post('matter-templates')
  async createTemplate(@Auth() auth: AuthContext, @ZBody(CreateMatterTemplateSchema) body: z.infer<typeof CreateMatterTemplateSchema>): Promise<MatterTemplateDTO> {
    noGuests(auth, 'create templates');
    if (!body.definition.phases.length) throw new BadRequestException('A template needs at least one phase');
    const [t] = await getDb().insert(matterTemplates).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name.trim(), description: body.description,
      practiceArea: body.practiceArea.trim() || 'General', definition: withIds(body.definition),
    }).returning();
    await this.audit.log(auth, 'matter.update', { type: 'matter_template', id: t!.id }, { op: 'template.create', name: t!.name });
    return toTemplateDTO(t!);
  }

  @Delete('matter-templates/:id')
  @HttpCode(204)
  async removeTemplate(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    assertUuid(id, 'Template');
    const [t] = await getDb().select().from(matterTemplates).where(eq(matterTemplates.id, id)).limit(1);
    if (!t || (t.workspaceId !== null && t.workspaceId !== auth.workspace.id)) throw new NotFoundException('Template not found');
    if (t.workspaceId === null) throw new ForbiddenException('System templates are read-only');
    if (t.ownerId !== auth.user.id && !isAdminRole(auth.role)) throw new ForbiddenException('Only the template owner or an admin can delete it');
    await getDb().delete(matterTemplates).where(eq(matterTemplates.id, id));
    await this.audit.log(auth, 'matter.update', { type: 'matter_template', id }, { op: 'template.delete', name: t.name });
  }

  /** Saves the matter's current phases and tasks as a workspace template (due dates become day offsets). */
  @Post('matters/:id/save-template')
  async saveTemplate(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(SaveMatterAsTemplateSchema) body: z.infer<typeof SaveMatterAsTemplateSchema>): Promise<MatterTemplateDTO> {
    noGuests(auth, 'create templates');
    const { matter } = await this.svc.matter(auth, id, 'view');
    const db = getDb();
    const phases = await db.select().from(matterPhases).where(eq(matterPhases.matterId, id)).orderBy(asc(matterPhases.ordinal));
    const taskRows = await db.select().from(tasks).where(eq(tasks.matterId, id)).orderBy(asc(tasks.ordinal), asc(tasks.createdAt));
    const wfIds = [...new Set(taskRows.map((t) => t.workflowId).filter((x): x is string => !!x))];
    const wfNames = new Map((wfIds.length ? await db.select({ id: workflows.id, name: workflows.name }).from(workflows).where(inArray(workflows.id, wfIds)) : []).map((w) => [w.id, w.name]));
    const start = matter.createdAt;
    const toTask = (t: TaskRow) => ({
      title: t.title, assigneeType: t.assigneeType,
      ...(t.description ? { description: t.description } : {}),
      ...(t.workflowId && wfNames.get(t.workflowId) ? { workflowName: wfNames.get(t.workflowId)! } : {}),
      ...(t.reviewGate ? { reviewGate: true } : {}),
      ...(t.dueDate ? { dueOffsetDays: Math.max(0, Math.round((t.dueDate.getTime() - Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate(), 12)) / DAY_MS)) } : {}),
    });
    const groups = phases.map((p) => ({ title: p.title, tasks: taskRows.filter((t) => t.phaseId === p.id).map(toTask) }));
    const loose = taskRows.filter((t) => !t.phaseId || !phases.some((p) => p.id === t.phaseId));
    if (loose.length) groups.push({ title: 'Other', tasks: loose.map(toTask) });
    if (!groups.length) throw new BadRequestException('This matter has no phases or tasks to save');
    const tplName = matter.templateId ? (await db.select({ practiceArea: matterTemplates.practiceArea }).from(matterTemplates).where(eq(matterTemplates.id, matter.templateId)).limit(1))[0] : undefined;
    const [t] = await db.insert(matterTemplates).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name.trim(),
      description: body.description ?? `Saved from the matter "${matter.name}".`,
      practiceArea: body.practiceArea?.trim() || tplName?.practiceArea || 'General',
      definition: withIds({ phases: groups }), metadata: { sourceMatterId: id },
    }).returning();
    await this.audit.log(auth, 'matter.update', { type: 'matter', id }, { op: 'template.save', templateId: t!.id });
    return toTemplateDTO(t!);
  }

  // ───────────────────────── My tasks ─────────────────────────

  /** Open tasks assigned to me, plus tasks waiting for my review, across matters I can access. */
  @Get('my-tasks')
  async myTasks(@Auth() auth: AuthContext, @Query('all') all?: string): Promise<MatterTaskDTO[]> {
    const db = getDb();
    const mine = or(
      eq(tasks.assigneeUserId, auth.user.id),
      and(eq(tasks.reviewerId, auth.user.id), eq(tasks.status, 'in_review')),
    )!;
    const conds = [eq(tasks.workspaceId, auth.workspace.id), mine];
    if (all !== '1') conds.push(ne(tasks.status, 'done'));
    const rows = await db.select().from(tasks).where(and(...conds))
      .orderBy(sql`${tasks.dueDate} asc nulls last`, desc(tasks.updatedAt)).limit(300);
    const matterIds = [...new Set(rows.map((t) => t.matterId))];
    // Phase 11 — J (F11): one visibility filter for all the matters, not a permission lookup per matter.
    const vis = await this.svc.visibleMatters(auth);
    const matterRows = matterIds.length ? await db.select().from(matters).where(and(inArray(matters.id, matterIds), vis.where)) : [];
    const perms = new Map<string, Permission>();
    const names = new Map<string, string>();
    for (const m of matterRows) { perms.set(m.id, vis.permission(m)); names.set(m.id, m.name); }
    return this.svc.taskDTOs(auth, rows.filter((t) => perms.has(t.matterId)), perms, names);
  }

  // ───────────────────────── helpers ─────────────────────────

  private async touch(matterId: string): Promise<void> {
    await getDb().update(matters).set({ updatedAt: new Date() }).where(eq(matters.id, matterId));
  }

  private async syncAgentTasks(matterId: string): Promise<void> {
    try {
      const ids = (await getDb().select({ id: tasks.id }).from(tasks)
        .where(and(eq(tasks.matterId, matterId), inArray(tasks.status, ['todo', 'in_progress']), sql`${tasks.agentRunId} is not null`)))
        .map((t) => t.id);
      if (ids.length) await ai().syncMatterAgentTasks({ taskIds: ids });
    } catch { /* best effort: the worker tick catches up */ }
  }
}

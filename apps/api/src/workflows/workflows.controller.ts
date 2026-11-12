import {
  BadRequestException, Controller, Delete, Get, HttpCode, Param, Patch, Post,
} from '@nestjs/common';
import type { z } from 'zod';
import { agentRuns, and, asc, eq, getDb, inArray, isNull, or, shares, workflows } from '@edura/db';
import { enqueueAgent } from '@edura/queue';
import {
  CreateWorkflowSchema, DraftWorkflowSchema, RunWorkflowSchema, WorkflowDefinitionSchema, workflowDefinitionProblems,
  type QueryContext, type WorkflowDTO, type WorkflowDefinition,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { toWorkflowDTO } from '../common/mappers.js';
import { Auth, isAdminRole, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { spaceGrantedIds } from '../common/screening.js';

const UpdateWorkflowSchema = CreateWorkflowSchema.partial();

/** Phase 8 — F: cross-step checks (branch targets, file-output sources, duplicate ids). */
function assertSoundDefinition(def: WorkflowDefinition | undefined): void {
  if (!def) return;
  const problems = workflowDefinitionProblems(def);
  if (problems.length) throw new BadRequestException(problems.slice(0, 5).join('; '));
}

@Controller('workflows')
export class WorkflowsController {
  constructor(private readonly access: AccessService, private readonly audit: AuditService) {}

  /** System workflows + this workspace's; unpublished ones only for their owner, admins and people they are shared with. */
  @Get()
  async list(@Auth() auth: AuthContext): Promise<WorkflowDTO[]> {
    // Phase 8 — P: user, group and workspace-wide shares, and approved space shares.
    const shared = isAdminRole(auth.role) ? [] : [...new Set([...await this.access.sharedIds(auth, 'workflow'), ...(await spaceGrantedIds(auth, 'workflow')).keys()])];
    const mine = isAdminRole(auth.role)
      ? eq(workflows.workspaceId, auth.workspace.id)
      : and(eq(workflows.workspaceId, auth.workspace.id), or(eq(workflows.published, true), eq(workflows.ownerId, auth.user.id),
        shared.length ? inArray(workflows.id, shared) : undefined));
    const rows = await getDb().select().from(workflows)
      .where(or(isNull(workflows.workspaceId), mine))
      .orderBy(asc(workflows.category), asc(workflows.name));
    return rows.map(toWorkflowDTO);
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateWorkflowSchema) body: z.infer<typeof CreateWorkflowSchema>): Promise<WorkflowDTO> {
    assertSoundDefinition(body.definition);
    const [wf] = await getDb().insert(workflows).values({
      workspaceId: auth.workspace.id, ownerId: auth.user.id, name: body.name.trim(), description: body.description,
      category: body.category, definition: body.definition,
    }).returning();
    await this.audit.log(auth, 'workflow.create', { type: 'workflow', id: wf!.id }, { name: wf!.name });
    return toWorkflowDTO(wf!);
  }

  // Declared before ':id' routes so 'draft' is never treated as an id.
  @Post('draft')
  @HttpCode(200)
  async draft(@ZBody(DraftWorkflowSchema) body: z.infer<typeof DraftWorkflowSchema>): Promise<WorkflowDefinition> {
    const drafted = await ai().draftWorkflow(body.description);
    const parsed = WorkflowDefinitionSchema.safeParse(drafted);
    if (!parsed.success) throw new BadRequestException('Could not draft a workflow from that description. Try adding more detail.');
    return parsed.data;
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<WorkflowDTO> {
    const { workflow } = await this.access.workflow(auth, id, 'view');
    return toWorkflowDTO(workflow);
  }

  @Patch(':id')
  async update(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(UpdateWorkflowSchema) body: z.infer<typeof UpdateWorkflowSchema>,
  ): Promise<WorkflowDTO> {
    const { workflow } = await this.access.workflow(auth, id, 'edit');
    assertSoundDefinition(body.definition);
    const patch: Partial<typeof workflows.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name.trim();
    if (body.description !== undefined) patch.description = body.description;
    if (body.category !== undefined) patch.category = body.category;
    if (body.definition !== undefined) {
      patch.definition = body.definition;
      patch.version = workflow.version + 1;
    }
    const [wf] = await getDb().update(workflows).set(patch).where(eq(workflows.id, id)).returning();
    await this.audit.log(auth, 'workflow.update', { type: 'workflow', id }, { fields: Object.keys(body), version: wf!.version });
    return toWorkflowDTO(wf!);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const { workflow } = await this.access.workflow(auth, id, 'owner');
    const db = getDb();
    await db.delete(shares).where(and(eq(shares.resourceType, 'workflow'), eq(shares.resourceId, id)));
    await db.delete(workflows).where(eq(workflows.id, id));
    await this.audit.log(auth, 'workflow.update', { type: 'workflow', id }, { op: 'delete', name: workflow.name });
  }

  @Post(':id/publish')
  @HttpCode(200)
  async publish(@Auth() auth: AuthContext, @Param('id') id: string): Promise<WorkflowDTO> {
    await this.access.workflow(auth, id, 'owner');
    const [wf] = await getDb().update(workflows).set({ published: true, updatedAt: new Date() })
      .where(eq(workflows.id, id)).returning();
    await this.audit.log(auth, 'workflow.publish', { type: 'workflow', id }, { name: wf!.name });
    return toWorkflowDTO(wf!);
  }

  /** Starts an agent run that follows this workflow's steps. */
  @Post(':id/run')
  async run(
    @Auth() auth: AuthContext, @Param('id') id: string,
    @ZBody(RunWorkflowSchema) body: z.infer<typeof RunWorkflowSchema>,
  ): Promise<{ runId: string }> {
    const { workflow } = await this.access.workflow(auth, id, 'view');
    const context: QueryContext = { sources: [], projectIds: body.projectId ? [body.projectId] : [], fileIds: body.fileIds };
    if (body.projectId) await this.access.project(auth, body.projectId, 'view');
    await this.access.assertFiles(auth, body.fileIds);
    if (workflow.definition.maxFiles && body.fileIds.length > workflow.definition.maxFiles) {
      throw new BadRequestException(`This workflow accepts at most ${workflow.definition.maxFiles} files`);
    }
    const task = workflow.description ? `${workflow.name}: ${workflow.description}` : workflow.name;
    const [run] = await getDb().insert(agentRuns).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, workflowId: id, task, context, inputs: body.inputs, status: 'planning',
    }).returning({ id: agentRuns.id });
    await enqueueAgent({ runId: run!.id, action: 'plan' });
    await this.audit.log(auth, 'workflow.run', { type: 'workflow', id }, { runId: run!.id, files: body.fileIds.length });
    return { runId: run!.id };
  }
}

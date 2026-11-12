import {
  BadRequestException, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Post,
} from '@nestjs/common';
import type { z } from 'zod';
import { agentRuns, agentSteps, and, changeProposals, customAgents, desc, eq, getDb, inArray, sql, workflows } from '@edura/db';
import { channel, enqueueAgent, publish } from '@edura/queue';
import {
  CreateProposalSchema, CustomAgentConfigSchema, SkipStepSchema, WorkflowDefinitionSchema, customAgentLinkOf, diffAgentConfigs, diffWorkflowDefinitions,
  workflowDefinitionProblems,
  type CustomAgentConfig, type CustomAgentDTO, type PlanStep, type ProposalDTO, type ProposalDiffEntry, type ProposalRecommendation,
  type WorkflowDTO, type WorkflowDefinition,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { toWorkflowDTO } from '../common/mappers.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { AgentBuilderService, configChanged } from '../agent-builder/agent-builder.service.js';

type ProposalRow = typeof changeProposals.$inferSelect;
type RunInsight = { status: string; error: string | null; retries: number; skipped: number; failedSteps: string[]; feedback: string[] };

const RECENT_RUNS = 15;

function toDTO(r: ProposalRow): ProposalDTO {
  return {
    id: r.id, resourceType: r.resourceType, resourceId: r.resourceId, kind: r.kind, message: r.message, status: r.status,
    baseVersion: r.baseVersion, rationale: r.rationale, recommendations: r.recommendations as unknown as ProposalRecommendation[],
    diff: r.diff as unknown as ProposalDiffEntry[], proposed: r.proposed, basedOn: r.basedOn, createdBy: r.userId,
    createdAt: r.createdAt.toISOString(), decidedAt: r.decidedAt?.toISOString() ?? null,
  };
}

/**
 * Phase 8 — F: workflow builder depth. Conversational "edit / improve this agent (or workflow)" proposals with a
 * reviewable diff (nothing changes until the user accepts), skipping optional steps while a run is in progress, and
 * the connector tools a connector step can use.
 */
@Controller()
export class WorkflowsP8Controller {
  constructor(private readonly access: AccessService, private readonly audit: AuditService, private readonly agents: AgentBuilderService) {}

  private assertAuthor(auth: AuthContext): void {
    if (auth.role === 'viewer' || auth.role === 'guest') throw new ForbiddenException('Your role cannot change agents or workflows');
  }

  /** What recent runs say about the resource (for "improve"). */
  private async insights(runIds: string[], rows: { id: string; status: string; error: string | null }[]): Promise<RunInsight[]> {
    if (!runIds.length) return [];
    const steps = await getDb().select({ runId: agentSteps.runId, kind: agentSteps.kind, label: agentSteps.label, output: agentSteps.output })
      .from(agentSteps).where(and(inArray(agentSteps.runId, runIds), inArray(agentSteps.kind, ['retry', 'worker', 'answer'])));
    return rows.map((r) => {
      const mine = steps.filter((s) => s.runId === r.id);
      const out = (s: (typeof mine)[number]) => (s.output ?? {}) as { status?: string; answer?: string };
      return {
        status: r.status, error: r.error, retries: mine.filter((s) => s.kind === 'retry').length,
        skipped: mine.filter((s) => s.kind === 'worker' && out(s).status === 'skipped').length,
        failedSteps: mine.filter((s) => s.kind === 'worker' && out(s).status === 'error').map((s) => s.label),
        feedback: mine.filter((s) => s.kind === 'answer').map((s) => out(s).answer ?? '').filter((a) => a && !/^(continue|ok|yes|approve|allow|deny)\W*$/i.test(a)),
      };
    });
  }

  private async openProposal(auth: AuthContext, type: 'custom_agent' | 'workflow', resourceId: string, basedOn?: string): Promise<ProposalRow | null> {
    if (!basedOn) return null;
    const [p] = await getDb().select().from(changeProposals)
      .where(and(eq(changeProposals.id, basedOn), eq(changeProposals.workspaceId, auth.workspace.id), eq(changeProposals.resourceType, type), eq(changeProposals.resourceId, resourceId))).limit(1);
    if (!p) throw new NotFoundException('Proposal not found');
    if (p.status !== 'proposed') throw new ConflictException('That proposal was already decided; start from the saved version');
    return p;
  }

  private async decided(auth: AuthContext, id: string, type: 'custom_agent' | 'workflow'): Promise<ProposalRow> {
    assertUuid(id, 'Proposal');
    const [p] = await getDb().select().from(changeProposals)
      .where(and(eq(changeProposals.id, id), eq(changeProposals.workspaceId, auth.workspace.id), eq(changeProposals.resourceType, type))).limit(1);
    if (!p) throw new NotFoundException('Proposal not found');
    if (p.status !== 'proposed') throw new ConflictException(`This proposal was already ${p.status}`);
    return p;
  }

  private async close(p: ProposalRow, status: 'accepted' | 'rejected' | 'stale'): Promise<ProposalRow> {
    const [row] = await getDb().update(changeProposals).set({ status, decidedAt: new Date() })
      .where(and(eq(changeProposals.id, p.id), eq(changeProposals.status, 'proposed'))).returning();
    if (!row) throw new ConflictException('This proposal was already decided');
    return row;
  }

  // ───────────── Custom agents ─────────────

  @Get('agent-builder/agents/:id/proposals')
  async agentProposals(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ProposalDTO[]> {
    const { row } = await this.agents.require(auth, id, 'edit');
    const rows = await getDb().select().from(changeProposals)
      .where(and(eq(changeProposals.resourceType, 'custom_agent'), eq(changeProposals.resourceId, row.id), eq(changeProposals.workspaceId, auth.workspace.id)))
      .orderBy(desc(changeProposals.createdAt)).limit(30);
    return rows.map(toDTO);
  }

  /** "Edit this agent" (message) or "Improve this agent" (model review of its configuration and recent runs). */
  @Post('agent-builder/agents/:id/proposals')
  async proposeAgent(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateProposalSchema) body: z.infer<typeof CreateProposalSchema>): Promise<ProposalDTO> {
    this.assertAuthor(auth);
    const { row } = await this.agents.require(auth, id, 'edit');
    const base = await this.openProposal(auth, 'custom_agent', row.id, body.basedOn);
    const current = ai().customAgentConfig(row);
    const start = base ? CustomAgentConfigSchema.parse(base.proposed) : current;
    let runs: RunInsight[] = [];
    if (body.kind === 'improve') {
      const recent = await getDb().select({ id: agentRuns.id, status: agentRuns.status, error: agentRuns.error }).from(agentRuns)
        .where(and(eq(agentRuns.workspaceId, auth.workspace.id), sql`${agentRuns.context}->>'customAgentId' = ${row.id}`))
        .orderBy(desc(agentRuns.createdAt)).limit(RECENT_RUNS);
      runs = await this.insights(recent.map((r) => r.id), recent);
    }
    const r = await ai().proposeAgentChange({
      config: start, kind: body.kind, message: body.message, runs, allowed: auth.workspace.settings?.allowedModelTiers,
      usage: { workspaceId: auth.workspace.id, userId: auth.user.id, feature: 'agent_builder' },
    });
    // The diff is always against the saved version (what accepting would change).
    const diff = diffAgentConfigs(current as never, r.config as never);
    const [p] = await getDb().insert(changeProposals).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, resourceType: 'custom_agent', resourceId: row.id, kind: body.kind, message: body.message,
      baseVersion: row.version, basedOn: base?.id ?? null, proposed: r.config as unknown as Record<string, unknown>,
      diff: diff as unknown as Record<string, unknown>[], rationale: r.rationale, recommendations: r.recommendations as unknown as Record<string, unknown>[],
    }).returning();
    if (base) await this.close(base, 'stale').catch(() => undefined);
    await this.audit.log(auth, 'agent_builder.proposal', { type: 'custom_agent', id: row.id }, { proposalId: p!.id, kind: body.kind, changes: diff.length });
    return toDTO(p!);
  }

  @Post('agent-builder/proposals/:pid/accept')
  @HttpCode(200)
  async acceptAgent(@Auth() auth: AuthContext, @Param('pid') pid: string): Promise<{ proposal: ProposalDTO; agent: CustomAgentDTO }> {
    this.assertAuthor(auth);
    const p = await this.decided(auth, pid, 'custom_agent');
    const { row, access } = await this.agents.require(auth, p.resourceId, 'edit');
    if (row.version !== p.baseVersion) {
      await this.close(p, 'stale');
      throw new ConflictException('The agent was saved since this proposal was made; ask again');
    }
    const current = ai().customAgentConfig(row);
    const config = await this.agents.validateConfig(auth, CustomAgentConfigSchema.parse(p.proposed) as CustomAgentConfig, current);
    const closed = await this.close(p, 'accepted');
    if (!configChanged({ ...current, handle: row.handle }, { ...config, handle: row.handle })) {
      return { proposal: toDTO(closed), agent: await this.agents.detail(auth, row, access) };
    }
    const note = `${p.kind === 'improve' ? 'Improvements' : 'Edit'} accepted: ${(p.message || p.rationale).slice(0, 240)}`;
    const [updated] = await getDb().update(customAgents).set(this.agents.nextVersion(row, config, row.handle, auth.user.id, note))
      .where(and(eq(customAgents.id, row.id), eq(customAgents.version, row.version))).returning();
    if (!updated) throw new ConflictException('This agent was changed by someone else; reload and try again');
    await this.audit.log(auth, 'agent_builder.proposal_decide', { type: 'custom_agent', id: row.id }, { proposalId: p.id, decision: 'accept', version: updated.version });
    await this.audit.log(auth, 'agent_builder.update', { type: 'custom_agent', id: row.id }, { version: updated.version, note, via: 'proposal' });
    return { proposal: toDTO(closed), agent: await this.agents.detail(auth, updated, access) };
  }

  @Post('agent-builder/proposals/:pid/reject')
  @HttpCode(200)
  async rejectAgent(@Auth() auth: AuthContext, @Param('pid') pid: string): Promise<ProposalDTO> {
    const p = await this.decided(auth, pid, 'custom_agent');
    await this.agents.require(auth, p.resourceId, 'edit');
    const closed = await this.close(p, 'rejected');
    await this.audit.log(auth, 'agent_builder.proposal_decide', { type: 'custom_agent', id: p.resourceId }, { proposalId: p.id, decision: 'reject' });
    return toDTO(closed);
  }

  // ───────────── Workflows ─────────────

  @Get('workflows/:id/proposals')
  async workflowProposals(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ProposalDTO[]> {
    const { workflow } = await this.access.workflow(auth, id, 'edit');
    const rows = await getDb().select().from(changeProposals)
      .where(and(eq(changeProposals.resourceType, 'workflow'), eq(changeProposals.resourceId, workflow.id), eq(changeProposals.workspaceId, auth.workspace.id)))
      .orderBy(desc(changeProposals.createdAt)).limit(30);
    return rows.map(toDTO);
  }

  /** "Edit this workflow" or "Improve this workflow" (model-generated recommendations from its definition and recent runs). */
  @Post('workflows/:id/proposals')
  async proposeWorkflow(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(CreateProposalSchema) body: z.infer<typeof CreateProposalSchema>): Promise<ProposalDTO> {
    this.assertAuthor(auth);
    const { workflow } = await this.access.workflow(auth, id, 'edit');
    if (!workflow.workspaceId) throw new ForbiddenException('Built-in workflows cannot be changed; duplicate it first');
    const base = await this.openProposal(auth, 'workflow', workflow.id, body.basedOn);
    const current = WorkflowDefinitionSchema.parse(workflow.definition);
    const start = base ? WorkflowDefinitionSchema.parse(base.proposed) : current;
    let runs: RunInsight[] = [];
    if (body.kind === 'improve') {
      const recent = await getDb().select({ id: agentRuns.id, status: agentRuns.status, error: agentRuns.error }).from(agentRuns)
        .where(and(eq(agentRuns.workspaceId, auth.workspace.id), eq(agentRuns.workflowId, workflow.id))).orderBy(desc(agentRuns.createdAt)).limit(RECENT_RUNS);
      runs = await this.insights(recent.map((r) => r.id), recent);
    }
    const r = await ai().proposeWorkflowChange({
      definition: start, kind: body.kind, message: body.message, runs, allowed: auth.workspace.settings?.allowedModelTiers,
      usage: { workspaceId: auth.workspace.id, userId: auth.user.id, feature: 'workflow' },
    });
    let definition: WorkflowDefinition = r.definition;
    if (workflowDefinitionProblems(definition).length) definition = start; // never propose a broken definition
    const diff = diffWorkflowDefinitions(current as never, definition as never);
    const [p] = await getDb().insert(changeProposals).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, resourceType: 'workflow', resourceId: workflow.id, kind: body.kind, message: body.message,
      baseVersion: workflow.version, basedOn: base?.id ?? null, proposed: definition as unknown as Record<string, unknown>,
      diff: diff as unknown as Record<string, unknown>[], rationale: r.rationale, recommendations: r.recommendations as unknown as Record<string, unknown>[],
    }).returning();
    if (base) await this.close(base, 'stale').catch(() => undefined);
    await this.audit.log(auth, 'workflow.proposal', { type: 'workflow', id: workflow.id }, { proposalId: p!.id, kind: body.kind, changes: diff.length });
    return toDTO(p!);
  }

  @Post('workflow-proposals/:pid/accept')
  @HttpCode(200)
  async acceptWorkflow(@Auth() auth: AuthContext, @Param('pid') pid: string): Promise<{ proposal: ProposalDTO; workflow: WorkflowDTO }> {
    this.assertAuthor(auth);
    const p = await this.decided(auth, pid, 'workflow');
    const { workflow } = await this.access.workflow(auth, p.resourceId, 'edit');
    if (workflow.version !== p.baseVersion) {
      await this.close(p, 'stale');
      throw new ConflictException('The workflow was saved since this proposal was made; ask again');
    }
    const parsed = WorkflowDefinitionSchema.safeParse(p.proposed);
    if (!parsed.success || workflowDefinitionProblems(parsed.data).length) throw new BadRequestException('The proposed definition is no longer valid');
    const closed = await this.close(p, 'accepted');
    const [wf] = await getDb().update(workflows).set({ definition: parsed.data, version: workflow.version + 1, updatedAt: new Date() })
      .where(and(eq(workflows.id, workflow.id), eq(workflows.version, workflow.version))).returning();
    if (!wf) throw new ConflictException('This workflow was changed by someone else; reload and try again');
    await this.audit.log(auth, 'workflow.proposal_decide', { type: 'workflow', id: workflow.id }, { proposalId: p.id, decision: 'accept', version: wf.version });
    await this.audit.log(auth, 'workflow.update', { type: 'workflow', id: workflow.id }, { fields: ['definition'], version: wf.version, via: 'proposal' });
    return { proposal: toDTO(closed), workflow: toWorkflowDTO(wf) };
  }

  @Post('workflow-proposals/:pid/reject')
  @HttpCode(200)
  async rejectWorkflow(@Auth() auth: AuthContext, @Param('pid') pid: string): Promise<ProposalDTO> {
    const p = await this.decided(auth, pid, 'workflow');
    await this.access.workflow(auth, p.resourceId, 'edit');
    const closed = await this.close(p, 'rejected');
    await this.audit.log(auth, 'workflow.proposal_decide', { type: 'workflow', id: p.resourceId }, { proposalId: p.id, decision: 'reject' });
    return toDTO(closed);
  }

  /** Allowed connector tools a connector step can call (the same allow-list agents use). */
  @Get('workflows-p8/connector-tools')
  async connectorTools(@Auth() auth: AuthContext): Promise<{ connectorId: string; connectorName: string; tool: string; description: string; requiresConfirmation: boolean }[]> {
    const bindings = await ai().loadConnectorBindings(auth.workspace.id, auth.user.id);
    return bindings.map((b) => ({ connectorId: b.connectorId, connectorName: b.connectorName, tool: b.tool, description: b.description.slice(0, 300), requiresConfirmation: b.requiresConfirmation }));
  }

  // ───────────── Runs: skip an optional step at run time ─────────────

  @Post('agents/runs/:id/steps/:stepId/skip')
  @HttpCode(202)
  async skip(@Auth() auth: AuthContext, @Param('id') id: string, @Param('stepId') stepId: string, @ZBody(SkipStepSchema) body: z.infer<typeof SkipStepSchema>): Promise<{ plan: PlanStep[] }> {
    const run = await this.access.agentRun(auth, id);
    const step = (run.plan ?? []).find((p) => p.id === stepId);
    if (!step) throw new NotFoundException('Step not found');
    if (!step.optional) throw new BadRequestException('Only optional steps can be skipped');
    if (step.status === 'done' || step.status === 'skipped' || step.status === 'error') throw new ConflictException('This step has already finished');
    if (['completed', 'failed', 'cancelled'].includes(run.status)) throw new ConflictException('This run has finished');
    const db = getDb();
    const reason = body.reason || 'Skipped by user';
    const [agg] = await db.select({ max: sql<number | null>`max(${agentSteps.ordinal})` }).from(agentSteps).where(eq(agentSteps.runId, id));
    await db.insert(agentSteps).values({
      runId: id, planStepId: stepId, ordinal: (agg?.max ?? -1) + 1, kind: 'skip_request', label: `Skip requested: ${step.title}`.slice(0, 300),
      input: { userId: auth.user.id }, output: { status: 'skipped', summary: reason, reason },
    });
    const plan = (run.plan ?? []).map((p) => (p.id === stepId ? { ...p, status: 'skipped' as const } : p));
    const waitingHere = run.status === 'awaiting_input' && !!run.pendingQuestion && (run.pendingQuestion.questionId === `q-${stepId}` || run.pendingQuestion.questionId.startsWith(`cs-${stepId}`));
    if (run.status === 'awaiting_approval' || waitingHere) {
      // Not executing right now: record the skip in the plan; a run paused on this step resumes without it.
      // (While paused on it, the executor records the skip on resume; before approval it is marked in the plan.)
      const set = waitingHere ? { pendingQuestion: null, status: 'running' as const, updatedAt: new Date() } : { plan, updatedAt: new Date() };
      const updated = await db.update(agentRuns).set(set).where(and(eq(agentRuns.id, id), eq(agentRuns.status, run.status))).returning({ id: agentRuns.id });
      if (updated.length && waitingHere) {
        await enqueueAgent({ runId: id, action: 'resume' });
        await publish(channel.agent(id), { type: 'agent.status', runId: id, status: 'running' }).catch(() => undefined);
      }
    }
    await publish(channel.agent(id), { type: 'plan.step', runId: id, stepId, status: 'skipped', note: reason }).catch(() => undefined);
    await this.audit.log(auth, 'agent.step_skip', { type: 'agent_run', id }, { planStepId: stepId, while: run.status });
    return { plan };
  }

  /** Whether a run belongs to a custom agent the caller may edit (for the run page's "Improve this agent" link). */
  @Get('agents/runs/:id/agent-link')
  async runAgent(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ customAgentId: string | null; workflowId: string | null }> {
    const run = await this.access.agentRun(auth, id);
    return { customAgentId: customAgentLinkOf(run.context)?.customAgentId ?? null, workflowId: run.workflowId };
  }
}

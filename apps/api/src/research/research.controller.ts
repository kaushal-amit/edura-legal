import {
  BadRequestException, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Patch, Post, Req, Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { and, desc, eq, getDb, messages, researchRuns, sql, threads } from '@edura/db';
import { channel, publish } from '@edura/queue';
import {
  ApproveResearchSchema, CreateResearchRunSchema, KNOWLEDGE_SOURCE_IDS, MAX_KNOWLEDGE_SOURCES_PER_QUERY, MAX_PROJECTS_PER_QUERY,
  RESEARCH_DEFAULT_BUDGET, RESEARCH_MAX_BUDGET, UpdateResearchPlanSchema,
  type KnowledgeSourceId, type ResearchBudget, type ResearchConfigDTO, type ResearchPlanEdit, type ResearchPlanStep, type ResearchRunDTO,
  type ResearchRunSummaryDTO, type ResearchSourceId,
} from '@edura/shared';
import { AccessService } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai, sources } from '../common/lazy.js';
import { contentDisposition, DOCX_MIME, normalizeSettings, slugify } from '../common/mappers.js';
import { SseService } from '../common/sse.service.js';
import { Auth, type AuthContext } from '../common/types.js';
import { ZBody } from '../common/zod.pipe.js';
import { budgetOf, metaOf, ResearchService, toResearchSummary, type ResearchRow } from './research.service.js';

const MAX_LIST = 200;
const RES = (id: string) => ({ type: 'research_run', id });
const metaPatch = (patch: Record<string, unknown>) => sql`${researchRuns.metadata} || ${JSON.stringify(patch)}::jsonb`;

@Controller('research')
export class ResearchController {
  constructor(
    private readonly svc: ResearchService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly sse: SseService,
  ) {}

  private async publish(runId: string, event: Record<string, unknown>) {
    await publish(channel.research(runId), { runId, ...event }).catch(() => undefined);
  }

  private available(auth: AuthContext, run: Pick<ResearchRow, 'sources' | 'projectIds'>): { available: ResearchSourceId[]; notes: string[] } {
    return ai().availableResearchSources(run, normalizeSettings(auth.workspace.settings));
  }

  /** Validate an edited plan against the run's available sources and budget. */
  private editedPlan(auth: AuthContext, run: ResearchRow, plan: ResearchPlanEdit, budget: ResearchBudget): ResearchPlanStep[] {
    const { available } = this.available(auth, run);
    const bad = [...new Set(plan.flatMap((s) => s.searches.map((x) => x.source)).filter((s) => !available.includes(s)))];
    if (bad.length) throw new BadRequestException(`Not available for this run: ${bad.join(', ')}. Available: ${available.join(', ') || 'none'}.`);
    const total = plan.reduce((n, s) => n + s.searches.length, 0);
    if (total > budget.maxSearches) throw new BadRequestException(`The plan has ${total} searches; the budget allows ${budget.maxSearches}.`);
    return ai().normalizeResearchPlan(plan, available, budget.maxSearches);
  }

  @Get('config')
  async config(@Auth() auth: AuthContext): Promise<ResearchConfigDTO> {
    const enabled = normalizeSettings(auth.workspace.settings).enabledSources;
    const list = sources().listSources();
    // Reachability is cached for 10 minutes in the sources package, so this only waits on the first call.
    const health = await Promise.all(list.map((s) => sources().sourceHealth(s.id)));
    return {
      courtListenerConfigured: sources().getSource('courtlistener').configured(),
      sources: list.map((s, i) => ({
        id: s.id, name: s.name, jurisdiction: s.jurisdiction, enabled: enabled.includes(s.id), configured: s.configured(),
        reachable: health[i]!.ok, issue: health[i]!.message,
      })),
      defaultBudget: RESEARCH_DEFAULT_BUDGET,
      maxBudget: RESEARCH_MAX_BUDGET,
    };
  }

  @Get()
  async list(@Auth() auth: AuthContext): Promise<ResearchRunSummaryDTO[]> {
    const rows = await getDb().select().from(researchRuns)
      .where(and(eq(researchRuns.workspaceId, auth.workspace.id), eq(researchRuns.userId, auth.user.id)))
      .orderBy(desc(researchRuns.updatedAt)).limit(MAX_LIST);
    return rows.map(toResearchSummary);
  }

  @Post()
  async create(@Auth() auth: AuthContext, @ZBody(CreateResearchRunSchema) body: z.infer<typeof CreateResearchRunSchema>): Promise<ResearchRunDTO> {
    const projectIds = [...new Set(body.projectIds)];
    for (const p of projectIds) await this.access.project(auth, p, 'view');
    const settings = normalizeSettings(auth.workspace.settings);
    const sourcesAsked = [...new Set(body.sources)] as KnowledgeSourceId[];
    if (!sourcesAsked.length && !projectIds.length) throw new BadRequestException('Pick at least one source or Vault project to research.');
    const budget = budgetOf(body.budget);
    const { available, notes } = ai().availableResearchSources({ sources: sourcesAsked, projectIds }, settings);
    if (!available.length) throw new BadRequestException(`None of the chosen sources can be searched. ${notes.join(' ')}`.trim());
    const [row] = await getDb().insert(researchRuns).values({
      workspaceId: auth.workspace.id, userId: auth.user.id, question: body.question,
      jurisdictions: [...new Set(body.jurisdictions)], sources: sourcesAsked, projectIds, status: 'planning',
      metadata: { budget, notes, available, usage: { searches: 0, inputTokens: 0, outputTokens: 0 } },
    }).returning();
    await this.svc.dispatch({ runId: row!.id, action: 'plan' });
    await this.audit.log(auth, 'research.create', RES(row!.id), { sources: sourcesAsked, projects: projectIds.length, jurisdictions: body.jurisdictions });
    return this.svc.detail(row!);
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ResearchRunDTO> {
    return this.svc.detail(await this.svc.run(auth, id));
  }

  @Get(':id/events')
  async events(@Auth() auth: AuthContext, @Param('id') id: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    await this.svc.run(auth, id);
    await this.sse.relay(req, res, channel.research(id), { recheck: (a) => this.svc.run(a, id).then(() => true) });
  }

  /** Save an edited plan (and budget) while it awaits approval. */
  @Patch(':id/plan')
  async updatePlan(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateResearchPlanSchema) body: z.infer<typeof UpdateResearchPlanSchema>): Promise<ResearchRunDTO> {
    const run = await this.svc.run(auth, id);
    if (run.status !== 'awaiting_approval') throw new ConflictException('The plan can only be edited while it awaits approval');
    const budget = budgetOf({ ...metaOf(run).budget, ...(body.budget ?? {}) });
    const plan = this.editedPlan(auth, run, body.plan, budget);
    const [row] = await getDb().update(researchRuns).set({ plan: plan as unknown as Record<string, unknown>[], updatedAt: new Date(), metadata: metaPatch({ budget }) })
      .where(eq(researchRuns.id, id)).returning();
    await this.audit.log(auth, 'research.create', RES(id), { op: 'plan_update', steps: plan.length, searches: plan.reduce((n, s) => n + s.searches.length, 0) });
    await this.publish(id, { type: 'research.plan', plan });
    return this.svc.detail(row!);
  }

  @Post(':id/approve')
  @HttpCode(200)
  async approve(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(ApproveResearchSchema) body: z.infer<typeof ApproveResearchSchema>): Promise<ResearchRunDTO> {
    const run = await this.svc.run(auth, id);
    if (run.status !== 'awaiting_approval') throw new ConflictException(`This run is ${run.status.replace('_', ' ')}, not awaiting approval`);
    const budget = budgetOf({ ...metaOf(run).budget, ...(body.budget ?? {}) });
    const plan = body.plan ? this.editedPlan(auth, run, body.plan, budget) : (run.plan as unknown as ResearchPlanStep[]);
    if (!plan.length) throw new BadRequestException('The plan has no steps');
    const [row] = await getDb().update(researchRuns).set({
      status: 'running', plan: plan as unknown as Record<string, unknown>[], error: null, updatedAt: new Date(), metadata: metaPatch({ budget, approvedAt: new Date().toISOString() }),
    }).where(and(eq(researchRuns.id, id), eq(researchRuns.status, 'awaiting_approval'))).returning();
    if (!row) throw new ConflictException('This run is no longer awaiting approval');
    await this.svc.dispatch({ runId: id, action: 'run' });
    await this.audit.log(auth, 'research.approve', RES(id), { edited: !!body.plan, searches: plan.reduce((n, s) => n + s.searches.length, 0), budget });
    await this.publish(id, { type: 'research.status', status: 'running' });
    return this.svc.detail(row);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ResearchRunDTO> {
    const run = await this.svc.run(auth, id);
    if (!['planning', 'awaiting_approval', 'running'].includes(run.status)) throw new ConflictException(`This run is already ${run.status}`);
    const [row] = await getDb().update(researchRuns).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(researchRuns.id, id)).returning();
    await this.audit.log(auth, 'research.cancel', RES(id), { from: run.status });
    await this.publish(id, { type: 'research.status', status: 'cancelled' });
    return this.svc.detail(row!);
  }

  /** Permanently remove one of your own finished (or not yet started) runs. Active runs must be stopped first. */
  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const run = await this.svc.run(auth, id);
    if (['planning', 'running'].includes(run.status)) throw new ConflictException('Stop this run before deleting it');
    await getDb().delete(researchRuns).where(eq(researchRuns.id, id));
    await this.audit.log(auth, 'research.delete', RES(id), { status: run.status });
  }

  /** Plan again (after a failure or a cancellation, or to start over from a fresh plan). */
  @Post(':id/replan')
  @HttpCode(200)
  async replan(@Auth() auth: AuthContext, @Param('id') id: string): Promise<ResearchRunDTO> {
    const run = await this.svc.run(auth, id);
    if (!['failed', 'cancelled', 'awaiting_approval'].includes(run.status)) throw new ConflictException(`A ${run.status} run cannot be planned again`);
    const [row] = await getDb().update(researchRuns).set({ status: 'planning', plan: [], report: null, citations: [], error: null, updatedAt: new Date() })
      .where(eq(researchRuns.id, id)).returning();
    await this.svc.dispatch({ runId: id, action: 'plan' });
    await this.audit.log(auth, 'research.create', RES(id), { op: 'replan', from: run.status });
    await this.publish(id, { type: 'research.status', status: 'planning' });
    return this.svc.detail(row!);
  }

  /** The report as .docx (citations as footnotes). */
  @Get(':id/export')
  async export(@Auth() auth: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const run = await this.svc.run(auth, id);
    if (auth.role === 'viewer' && auth.workspace.settings?.blockDownloadsForViewers) throw new ForbiddenException('Downloads are disabled for viewers in this workspace');
    if (run.status !== 'done' || !run.report) throw new ConflictException('The report is not ready yet');
    const title = metaOf(run).title || run.question.slice(0, 80);
    const buf = await ai().markdownToDocx({ title, markdown: await ai().dlpFilterExport(auth.workspace.id, auth.user.id, run.report, 'research'), citations: run.citations ?? [], includeCitations: true });
    await this.audit.log(auth, 'research.export', RES(id), { format: 'docx' });
    res.setHeader('Content-Type', DOCX_MIME);
    res.setHeader('Content-Disposition', contentDisposition(`${slugify(title, 'research')}.docx`));
    res.setHeader('Content-Length', String(buf.length));
    res.end(buf);
  }

  /** Open the report in an Assist thread (question + report with its citations) to continue there. */
  @Post(':id/thread')
  @HttpCode(200)
  async toThread(@Auth() auth: AuthContext, @Param('id') id: string): Promise<{ threadId: string }> {
    const run = await this.svc.run(auth, id);
    if (run.status !== 'done' || !run.report) throw new ConflictException('The report is not ready yet');
    const db = getDb();
    if (run.threadId) {
      const [t] = await db.select({ id: threads.id }).from(threads).where(and(eq(threads.id, run.threadId), eq(threads.ownerId, auth.user.id))).limit(1);
      if (t) return { threadId: t.id };
    }
    const meta = metaOf(run);
    const context = {
      sources: (run.sources as KnowledgeSourceId[]).filter((s) => (KNOWLEDGE_SOURCE_IDS as readonly string[]).includes(s)).slice(0, MAX_KNOWLEDGE_SOURCES_PER_QUERY),
      projectIds: run.projectIds.slice(0, MAX_PROJECTS_PER_QUERY),
      fileIds: [] as string[],
    };
    const title = (meta.title || run.question).slice(0, 200);
    const [thread] = await db.insert(threads).values({ workspaceId: auth.workspace.id, ownerId: auth.user.id, title, context }).returning({ id: threads.id });
    await db.insert(messages).values({ threadId: thread!.id, role: 'user', content: run.question, context });
    await db.insert(messages).values({
      threadId: thread!.id, role: 'assistant', content: run.report, outputKind: 'answer', citations: run.citations ?? [], context,
      steps: [{ tool: 'research', label: 'Research report', summary: `${meta.usage.searches} searches, ${(run.citations ?? []).length} citations` }],
    });
    await db.update(researchRuns).set({ threadId: thread!.id, updatedAt: new Date() }).where(eq(researchRuns.id, id));
    await this.audit.log(auth, 'thread.create', { type: 'thread', id: thread!.id }, { fromResearch: id });
    await this.audit.log(auth, 'research.export', RES(id), { format: 'thread', threadId: thread!.id });
    return { threadId: thread!.id };
  }
}

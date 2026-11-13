// Phase 13 — V: answer feedback (thumbs up / down with optional reasons) on Assist answers, review-grid cells, contract
// findings, research reports and agent outputs. Anyone who can read the resource can rate it; one rating per person.
import { BadRequestException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Put } from '@nestjs/common';
import type { z } from 'zod';
import {
  agentSteps, and, answerFeedback, contractFindings, desc, eq, getDb, gridCells, gridColumns, isNotNull, messages, threads,
} from '@edura/db';
import {
  FEEDBACK_FEATURE_OF, FEEDBACK_RESOURCE_TYPES, MyFeedbackQuerySchema, SubmitFeedbackSchema,
  type FeedbackResourceType, type MyFeedbackDTO,
} from '@edura/shared';
import { AccessService, assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { AllowViewer, Auth, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { ResearchService } from '../research/research.service.js';

type Row = typeof answerFeedback.$inferSelect;
const toDto = (r: Row): MyFeedbackDTO => ({
  resourceType: r.resourceType, resourceId: r.resourceId, rating: r.rating, reasons: r.reasons, comment: r.comment, updatedAt: r.updatedAt.toISOString(),
});

/** What the feedback row records about the rated output: its container, model and prompt version (a hash, not text). */
interface Target { scopeId: string | null; model: string | null; promptVersion: string | null; context: Record<string, unknown> }

@Controller('feedback')
export class FeedbackController {
  constructor(
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly contracts: ContractsService,
    private readonly research: ResearchService,
  ) {}

  /** Loads the resource in the caller's workspace and checks read access (404 when invisible, 403 when not readable). */
  private async target(auth: AuthContext, type: FeedbackResourceType, id: string): Promise<Target> {
    assertUuid(id, 'Resource');
    const db = getDb();
    const hash = (s: string) => ai().promptHash(s);
    switch (type) {
      case 'message': {
        const [m] = await db.select({ m: messages, workspaceId: threads.workspaceId }).from(messages).innerJoin(threads, eq(threads.id, messages.threadId))
          .where(eq(messages.id, id)).limit(1);
        if (!m || m.workspaceId !== auth.workspace.id || m.m.role !== 'assistant') throw new NotFoundException('Answer not found');
        await this.access.thread(auth, m.m.threadId, 'view');
        const cites = m.m.citations ?? [];
        return {
          scopeId: m.m.threadId, model: m.m.model, promptVersion: `assist:${m.m.outputKind ?? 'answer'}`,
          context: { outputKind: m.m.outputKind ?? 'answer', citations: cites.length, verified: cites.filter((c) => c.verification === 'verified').length },
        };
      }
      case 'grid_cell': {
        const [c] = await db.select({ cell: gridCells, col: gridColumns }).from(gridCells).innerJoin(gridColumns, eq(gridColumns.id, gridCells.columnId))
          .where(eq(gridCells.id, id)).limit(1);
        if (!c) throw new NotFoundException('Cell not found');
        await this.access.grid(auth, c.cell.gridId, 'view');
        return {
          scopeId: c.cell.gridId, model: null, promptVersion: `grid_column:${hash(`${c.col.type}\n${c.col.prompt}`)}`,
          context: { columnId: c.col.id, rowId: c.cell.rowId, status: c.cell.status, verdict: c.cell.verdict, citations: (c.cell.citations ?? []).length },
        };
      }
      case 'contract_finding': {
        const [f] = await db.select().from(contractFindings).where(eq(contractFindings.id, id)).limit(1);
        if (!f) throw new NotFoundException('Finding not found');
        await this.contracts.contract(auth, f.contractId, 'view');
        return {
          scopeId: f.contractId, model: null, promptVersion: `playbook_rule:${hash(`${f.ruleId ?? ''}\n${f.ruleTitle}`)}`,
          context: { ruleId: f.ruleId, versionId: f.versionId, label: f.label, status: f.status, citations: (f.citations ?? []).length },
        };
      }
      case 'research_report': {
        const r = await this.research.run(auth, id);
        if (!r.report) throw new BadRequestException('This research run has no report yet');
        return { scopeId: r.id, model: null, promptVersion: `research:${hash(r.question)}`, context: { status: r.status, citations: r.citations.length } };
      }
      case 'agent_output': {
        const run = await this.access.agentRun(auth, id);
        if (!run.output) throw new BadRequestException('This agent run has no output yet');
        const [step] = await db.select({ model: agentSteps.model }).from(agentSteps).where(and(eq(agentSteps.runId, run.id), isNotNull(agentSteps.model)))
          .orderBy(desc(agentSteps.ordinal)).limit(1);
        return {
          scopeId: run.id, model: step?.model ?? null,
          promptVersion: run.workflowId ? `workflow:${run.workflowId}` : `agent:${hash(run.task)}`,
          context: { status: run.status, citations: run.outputCitations.length, workflowId: run.workflowId },
        };
      }
    }
  }

  @Get('mine')
  async mine(@Auth() auth: AuthContext, @ZQuery(MyFeedbackQuerySchema) q: z.infer<typeof MyFeedbackQuerySchema>): Promise<MyFeedbackDTO[]> {
    const rows = await getDb().select().from(answerFeedback).where(and(
      eq(answerFeedback.workspaceId, auth.workspace.id), eq(answerFeedback.userId, auth.user.id),
      eq(answerFeedback.resourceType, q.resourceType), eq(answerFeedback.scopeId, q.scopeId),
    )).limit(2000);
    return rows.map(toDto);
  }

  /** Creates or replaces the caller's rating of one resource. Reasons and the comment are kept for a thumbs down only. */
  @Put()
  @AllowViewer()
  async submit(@Auth() auth: AuthContext, @ZBody(SubmitFeedbackSchema) body: z.infer<typeof SubmitFeedbackSchema>): Promise<MyFeedbackDTO> {
    const t = await this.target(auth, body.resourceType, body.resourceId);
    const down = body.rating === 'down';
    const values = {
      workspaceId: auth.workspace.id, userId: auth.user.id, resourceType: body.resourceType, resourceId: body.resourceId,
      scopeId: t.scopeId, feature: FEEDBACK_FEATURE_OF[body.resourceType], rating: body.rating,
      reasons: down ? [...new Set(body.reasons)] : [], comment: down ? body.comment : '',
      model: t.model, promptVersion: t.promptVersion, context: t.context, updatedAt: new Date(),
    };
    const [row] = await getDb().insert(answerFeedback).values(values)
      .onConflictDoUpdate({
        target: [answerFeedback.resourceType, answerFeedback.resourceId, answerFeedback.userId],
        set: { rating: values.rating, reasons: values.reasons, comment: values.comment, model: values.model, promptVersion: values.promptVersion, context: values.context, updatedAt: values.updatedAt },
      }).returning();
    await this.audit.log(auth, 'feedback.submit', { type: body.resourceType, id: body.resourceId }, {
      rating: body.rating, reasons: values.reasons, feature: values.feature, hasComment: !!values.comment,
    });
    return toDto(row!);
  }

  @Delete(':resourceType/:resourceId')
  @AllowViewer()
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('resourceType') resourceType: string, @Param('resourceId') resourceId: string): Promise<void> {
    if (!(FEEDBACK_RESOURCE_TYPES as readonly string[]).includes(resourceType)) throw new BadRequestException('Unknown resource type');
    assertUuid(resourceId, 'Resource');
    const rows = await getDb().delete(answerFeedback).where(and(
      eq(answerFeedback.workspaceId, auth.workspace.id), eq(answerFeedback.userId, auth.user.id),
      eq(answerFeedback.resourceType, resourceType as FeedbackResourceType), eq(answerFeedback.resourceId, resourceId),
    )).returning({ id: answerFeedback.id });
    if (!rows.length) throw new NotFoundException('No feedback to remove');
    await this.audit.log(auth, 'feedback.delete', { type: resourceType, id: resourceId }, {});
  }
}

// Phase 11 — B3: Command Center extras on Insights. Saved analytics questions (a whitelisted spec over the existing
// metrics, re-run on demand, optionally emailed weekly by the worker) and Insights reports as .docx and .pptx.
import { Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { and, desc, eq, getDb, inArray, savedInsightQuestions, users } from '@edura/db';
import {
  INSIGHT_PERIOD_DAYS, InsightsReportQuerySchema, SaveInsightQuestionSchema, UpdateInsightQuestionSchema,
  type PersonRefDTO, type SavedInsightQuestionDTO, type SavedInsightRunDTO,
} from '@edura/shared';
import {
  INSIGHT_FEATURE_LABELS, buildInsightsSeries, clampInsightsDays, computeInsightsKpis, describeInsightsSeries, insightsFeatureForAction,
  insightsReportDocx, insightsReportFigures, insightsReportPptx, type InsightsReportInput,
} from '@edura/ai';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { contentDisposition } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { loadActionRows, loadGroups, loadUsageRows, loadUserLabels } from '../insights/insights.data.js';
import { assertSensitiveExports } from './p11.service.js';

type Row = typeof savedInsightQuestions.$inferSelect;
const DAY_MS = 86_400_000;
const CONTENT_TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;

async function toDtos(rows: Row[]): Promise<SavedInsightQuestionDTO[]> {
  const ids = [...new Set(rows.map((r) => r.createdBy).filter((x): x is string => !!x))];
  const people = ids.length ? await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ids)) : [];
  const byId = new Map<string, PersonRefDTO>(people.map((p) => [p.id, p]));
  return rows.map((r) => ({
    id: r.id, name: r.name, question: r.question, spec: r.spec, scheduleWeekly: r.scheduleWeekly, scheduleDay: r.scheduleDay,
    lastRunAt: r.lastRunAt?.toISOString() ?? null, lastSentAt: r.lastSentAt?.toISOString() ?? null,
    createdBy: r.createdBy ? byId.get(r.createdBy) ?? null : null, createdAt: r.createdAt.toISOString(),
  }));
}

@Controller('insights')
@Roles('owner', 'admin')
export class InsightsP11Controller {
  constructor(private readonly audit: AuditService) {}

  private async load(auth: AuthContext, id: string): Promise<Row> {
    assertUuid(id, 'Saved question');
    const [row] = await getDb().select().from(savedInsightQuestions)
      .where(and(eq(savedInsightQuestions.id, id), eq(savedInsightQuestions.workspaceId, auth.workspace.id))).limit(1);
    if (!row) throw new NotFoundException('Saved question not found');
    return row;
  }

  private async runSpec(auth: AuthContext, row: Pick<Row, 'spec'>): Promise<{ series: SavedInsightRunDTO['series']; answer: string }> {
    const now = new Date();
    const days = INSIGHT_PERIOD_DAYS[row.spec.period];
    const since = new Date(now.getTime() - days * DAY_MS);
    const [usage, actions] = await Promise.all([loadUsageRows(auth.workspace.id, since), loadActionRows(auth.workspace.id, since)]);
    const userLabels = new Map<string, string>();
    if (row.spec.groupBy === 'user') {
      const ids = [...new Set([...usage.map((r) => r.userId), ...actions.map((r) => r.userId)].filter((x): x is string => !!x))];
      for (const [id, l] of await loadUserLabels(auth.workspace.id, ids)) userLabels.set(id, l.name || l.email);
    }
    const series = buildInsightsSeries({
      spec: row.spec, now, days, usage, actions, userLabels,
      groups: row.spec.groupBy === 'group' ? await loadGroups(auth.workspace.id) : [],
    });
    return { series, answer: describeInsightsSeries(series) };
  }

  @Get('questions')
  async list(@Auth() auth: AuthContext): Promise<SavedInsightQuestionDTO[]> {
    const rows = await getDb().select().from(savedInsightQuestions).where(eq(savedInsightQuestions.workspaceId, auth.workspace.id))
      .orderBy(desc(savedInsightQuestions.createdAt)).limit(100);
    return toDtos(rows);
  }

  @Post('questions')
  @HttpCode(201)
  async create(@Auth() auth: AuthContext, @ZBody(SaveInsightQuestionSchema) body: z.infer<typeof SaveInsightQuestionSchema>): Promise<SavedInsightQuestionDTO> {
    const [row] = await getDb().insert(savedInsightQuestions).values({
      workspaceId: auth.workspace.id, createdBy: auth.user.id, name: body.name, question: body.question, spec: body.spec,
      scheduleWeekly: body.scheduleWeekly, scheduleDay: body.scheduleDay,
    }).returning();
    await this.audit.log(auth, 'insights.question_save', { type: 'insights_question', id: row!.id }, { op: 'create', weekly: body.scheduleWeekly });
    return (await toDtos([row!]))[0]!;
  }

  @Patch('questions/:id')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @ZBody(UpdateInsightQuestionSchema) body: z.infer<typeof UpdateInsightQuestionSchema>): Promise<SavedInsightQuestionDTO> {
    const row = await this.load(auth, id);
    const patch: Partial<typeof savedInsightQuestions.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.spec !== undefined) patch.spec = body.spec;
    if (body.scheduleWeekly !== undefined) patch.scheduleWeekly = body.scheduleWeekly;
    if (body.scheduleDay !== undefined) patch.scheduleDay = body.scheduleDay;
    const [saved] = await getDb().update(savedInsightQuestions).set(patch).where(eq(savedInsightQuestions.id, row.id)).returning();
    await this.audit.log(auth, 'insights.question_save', { type: 'insights_question', id }, { op: 'update', fields: Object.keys(body) });
    return (await toDtos([saved!]))[0]!;
  }

  @Delete('questions/:id')
  @HttpCode(204)
  async remove(@Auth() auth: AuthContext, @Param('id') id: string): Promise<void> {
    const row = await this.load(auth, id);
    await getDb().delete(savedInsightQuestions).where(eq(savedInsightQuestions.id, row.id));
    await this.audit.log(auth, 'insights.question_delete', { type: 'insights_question', id }, { name: row.name });
  }

  /** Re-runs the saved spec against current data (fixed, parameterised queries; nothing from the model). */
  @Post('questions/:id/run')
  @HttpCode(200)
  async run(@Auth() auth: AuthContext, @Param('id') id: string): Promise<SavedInsightRunDTO> {
    const row = await this.load(auth, id);
    const { series, answer } = await this.runSpec(auth, row);
    const [saved] = await getDb().update(savedInsightQuestions).set({ lastRunAt: new Date(), lastResult: series }).where(eq(savedInsightQuestions.id, row.id)).returning();
    await this.audit.log(auth, 'insights.question_run', { type: 'insights_question', id }, { metric: row.spec.metric, groupBy: row.spec.groupBy });
    return { question: (await toDtos([saved!]))[0]!, answer, series };
  }

  /**
   * The Insights view as a Word report or a slide summary. Workspace usage by member is a sensitive export, so the
   * caller's role must hold the sensitive-exports capability.
   */
  @Get('report')
  async report(@Auth() auth: AuthContext, @ZQuery(InsightsReportQuerySchema) q: z.infer<typeof InsightsReportQuerySchema>, @Res() res: Response): Promise<void> {
    await assertSensitiveExports(auth);
    const days = clampInsightsDays(q.days, 30);
    const now = new Date();
    const since = new Date(now.getTime() - Math.max(days, 30) * DAY_MS);
    const [usage, actions] = await Promise.all([loadUsageRows(auth.workspace.id, since), loadActionRows(auth.workspace.id, since)]);
    const kpis = computeInsightsKpis({ usage, actions, now, days });
    const cutoff = new Date(now.getTime() - days * DAY_MS).toISOString().slice(0, 10);
    const figures = insightsReportFigures(usage.filter((u) => u.day >= cutoff), actions.filter((a) => a.day >= cutoff), insightsFeatureForAction);
    let question: InsightsReportInput['question'] = null;
    if (q.questionId) {
      const row = await this.load(auth, q.questionId);
      const r = await this.runSpec(auth, row);
      question = { name: row.name, answer: r.answer, totals: r.series.totals.map((t) => ({ label: t.label, value: t.value })) };
    }
    const label = (f: string) => INSIGHT_FEATURE_LABELS[f as keyof typeof INSIGHT_FEATURE_LABELS] ?? f.replace(/_/g, ' ');
    const input: InsightsReportInput = {
      title: question ? `Insights: ${question.name}` : 'Insights report', workspaceName: auth.workspace.name, days, generatedAt: now,
      kpis: [
        { label: 'Active people (period)', value: String(kpis.activeUsers) },
        { label: 'Daily / weekly / monthly active', value: `${kpis.dau} / ${kpis.wau} / ${kpis.mau}` },
        { label: 'Feature actions', value: kpis.featureActions.toLocaleString('en-GB') },
        { label: 'Model calls', value: kpis.llmCalls.toLocaleString('en-GB') },
        { label: 'Estimated cost (USD)', value: kpis.estimatedCost.toFixed(2) },
      ],
      byFeature: figures.byFeature.map((f) => ({ ...f, feature: label(f.feature) })),
      byModel: figures.byModel,
      question,
    };
    const buf = q.format === 'docx' ? await insightsReportDocx(input) : await insightsReportPptx(input);
    await this.audit.log(auth, 'insights.report_export', { type: 'workspace', id: auth.workspace.id }, { format: q.format, days, questionId: q.questionId ?? null });
    res.setHeader('Content-Type', CONTENT_TYPES[q.format]);
    res.setHeader('Content-Disposition', contentDisposition(`edura-insights-${now.toISOString().slice(0, 10)}.${q.format}`));
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(buf);
  }
}

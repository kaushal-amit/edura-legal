// Phase 13 — V: Insights for admins: answer feedback (rates, reasons, recent thumbs-down, turn one into an eval case),
// value realisation (assumptions, summary, the value report and its .docx / .pptx export) and adoption analytics.
import { BadRequestException, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { eq, getDb, users } from '@edura/db';
import {
  AdoptionQuerySchema, DEFAULT_VALUE_ASSUMPTIONS, FeedbackInsightsQuerySchema, VALUE_ACTIVITY_SOURCES, ValueAssumptionsSchema,
  ValueQuerySchema, ValueReportQuerySchema,
  type AdoptionDTO, type FeedbackEvalCaseDTO, type FeedbackInsightsDTO, type ValueAssumptionsDTO, type ValueReportDTO, type ValueSummaryDTO,
} from '@edura/shared';
import { assertUuid } from '../common/access.service.js';
import { AuditService } from '../common/audit.service.js';
import { ai } from '../common/lazy.js';
import { contentDisposition } from '../common/mappers.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import { assertSensitiveExports } from '../preview-p11/p11.service.js';

const CONTENT_TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
} as const;
const days = (raw: string | undefined, def = 30) => ai().clampInsightsDays(raw, def);

@Controller('insights')
@Roles('owner', 'admin')
export class ValueInsightsController {
  constructor(private readonly audit: AuditService) {}

  // ───────── feedback ─────────

  @Get('feedback')
  async feedback(@Auth() auth: AuthContext, @ZQuery(FeedbackInsightsQuerySchema) q: z.infer<typeof FeedbackInsightsQuerySchema>): Promise<FeedbackInsightsDTO> {
    return ai().feedbackInsights(auth.workspace.id, days(q.days), q.feature);
  }

  @Post('feedback/:id/eval-case')
  @HttpCode(201)
  async evalCase(@Auth() auth: AuthContext, @Param('id') id: string): Promise<FeedbackEvalCaseDTO> {
    const r = await ai().feedbackToEvalCase(auth.workspace.id, assertUuid(id, 'Feedback'), auth.user.id);
    if (r.kind === 'not_found') throw new NotFoundException('Feedback not found');
    if (r.kind === 'not_negative') throw new BadRequestException('Only thumbs-down feedback can become an evaluation case');
    if (r.kind === 'gone') throw new ConflictException('The rated item (or its document text) no longer exists, so no case can be built from it');
    if (!r.result.existing) {
      await this.audit.log(auth, 'feedback.eval_case', { type: 'eval_case', id: r.result.evalCaseId }, { feedbackId: id, setId: r.result.evalSetId });
    }
    return r.result;
  }

  // ───────── value ─────────

  @Get('value/assumptions')
  async assumptions(@Auth() auth: AuthContext): Promise<ValueAssumptionsDTO> {
    const a = await ai().loadValueAssumptions(auth.workspace.id);
    const [by] = a.updatedBy ? await getDb().select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, a.updatedBy)).limit(1) : [];
    return {
      settings: a.settings, configured: a.configured, updatedAt: a.updatedAt?.toISOString() ?? null, updatedBy: by ?? null,
      defaults: DEFAULT_VALUE_ASSUMPTIONS, sources: VALUE_ACTIVITY_SOURCES,
    };
  }

  @Put('value/assumptions')
  async saveAssumptions(@Auth() auth: AuthContext, @ZBody(ValueAssumptionsSchema) body: z.infer<typeof ValueAssumptionsSchema>): Promise<ValueAssumptionsDTO> {
    await ai().saveValueAssumptions(auth.workspace.id, auth.user.id, body);
    await this.audit.log(auth, 'value.assumptions_update', { type: 'workspace', id: auth.workspace.id }, {
      currency: body.currency, rateBasis: body.rateBasis, blendedHourlyRate: body.blendedHourlyRate, outsideCounselHourlyRate: body.outsideCounselHourlyRate,
      minutes: Object.fromEntries(Object.entries(body.activities).map(([k, v]) => [k, v.enabled ? v.minutes : null])),
    });
    return this.assumptions(auth);
  }

  @Get('value')
  async value(@Auth() auth: AuthContext, @ZQuery(ValueQuerySchema) q: z.infer<typeof ValueQuerySchema>): Promise<ValueSummaryDTO> {
    return ai().valueSummary(auth.workspace.id, days(q.days));
  }

  @Get('value/report')
  async report(@Auth() auth: AuthContext, @ZQuery(ValueQuerySchema) q: z.infer<typeof ValueQuerySchema>): Promise<ValueReportDTO> {
    return ai().valueReport(auth.workspace.id, days(q.days, 90));
  }

  /** The value report as a Word document or a slide deck. Workspace usage figures are a sensitive export. */
  @Get('value/export')
  async export(@Auth() auth: AuthContext, @ZQuery(ValueReportQuerySchema) q: z.infer<typeof ValueReportQuerySchema>, @Res() res: Response): Promise<void> {
    await assertSensitiveExports(auth);
    const d = days(q.days, 90);
    const now = new Date();
    const [report, a] = await Promise.all([ai().valueReport(auth.workspace.id, d, now), ai().loadValueAssumptions(auth.workspace.id)]);
    const input = { workspaceName: auth.workspace.name, report, assumptions: a.settings, generatedAt: now };
    const buf = q.format === 'docx' ? await ai().valueReportDocx(input) : await ai().valueReportPptx(input);
    await this.audit.log(auth, 'value.report_export', { type: 'workspace', id: auth.workspace.id }, { format: q.format, days: d });
    res.setHeader('Content-Type', CONTENT_TYPES[q.format]);
    res.setHeader('Content-Disposition', contentDisposition(`edura-value-report-${now.toISOString().slice(0, 10)}.${q.format}`));
    res.setHeader('Content-Length', String(buf.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(buf);
  }

  // ───────── adoption ─────────

  @Get('adoption')
  async adoption(@Auth() auth: AuthContext, @ZQuery(AdoptionQuerySchema) q: z.infer<typeof AdoptionQuerySchema>): Promise<AdoptionDTO> {
    return ai().adoptionView(auth.workspace.id, days(q.days));
  }

  /** Runs the daily rollup for this workspace now (the worker also runs it every hour). */
  @Post('adoption/refresh')
  @HttpCode(200)
  async refresh(@Auth() auth: AuthContext, @ZQuery(AdoptionQuerySchema) q: z.infer<typeof AdoptionQuerySchema>): Promise<AdoptionDTO> {
    const r = await ai().rollupAdoption(auth.workspace.id);
    await this.audit.log(auth, 'adoption.refresh', { type: 'workspace', id: auth.workspace.id }, { from: r.from, to: r.to, userDays: r.userDays });
    return ai().adoptionView(auth.workspace.id, days(q.days));
  }
}

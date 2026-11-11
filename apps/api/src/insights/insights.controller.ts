import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import {
  AskInsightsSchema, DEFAULT_ROI_SETTINGS, INSIGHT_PERIOD_DAYS, InsightsDaysQuerySchema, InsightsTimeseriesQuerySchema,
  RoiSettingsSchema, type InsightPeriod, type InsightsAskDTO, type InsightsGroupRowDTO, type InsightsOverviewDTO,
  type InsightsSeriesDTO, type InsightsSpec, type InsightsUserRowDTO, type RoiSettings,
} from '@edura/shared';
import {
  buildInsightsSeries, clampInsightsDays, computeInsightsKpis, computeInsightsRoi, describeInsightsSeries,
  insightsEstimateCost, insightsFeatureCounts, insightsFeatureForAction, insightsListDays,
  type InsightsActionRow, type InsightsUsageRow,
} from '@edura/ai';
import { ai } from '../common/lazy.js';
import { AuditService } from '../common/audit.service.js';
import { Auth, Roles, type AuthContext } from '../common/types.js';
import { ZBody, ZQuery } from '../common/zod.pipe.js';
import {
  groupTable, loadActionRows, loadGroups, loadUsageRows, loadUserLabels, saveRoi, storedRoi, userTable,
} from './insights.data.js';

const DAY_MS = 86_400_000;

/** The smallest allowed period that covers `days`. */
function periodFor(days: number): InsightPeriod {
  if (days <= 7) return '7d';
  if (days <= 30) return '30d';
  if (days <= 90) return '90d';
  return '365d';
}

/** Admin-only adoption analytics. Usage comes from usage_events and audit_events through fixed queries. */
@Controller('insights')
@Roles('owner', 'admin')
export class InsightsController {
  constructor(private readonly audit: AuditService) {}

  @Get('overview')
  async overview(@Auth() auth: AuthContext, @ZQuery(InsightsDaysQuerySchema) query: z.infer<typeof InsightsDaysQuerySchema>): Promise<InsightsOverviewDTO> {
    const days = clampInsightsDays(query.days, 30);
    const now = new Date();
    // At least 30 days of rows, so the DAU/WAU/MAU windows are always complete.
    const { usage, actions } = await this.rows(auth, now, Math.max(days, 30));
    const kpis = computeInsightsKpis({ usage, actions, now, days });

    const inWindow = new Set(insightsListDays(now, days));
    const features = new Map<string, { actions: number; llmCalls: number }>();
    const models = new Map<string, { tier: string; calls: number; inputTokens: number; outputTokens: number; estimatedCost: number }>();
    for (const r of actions) {
      const f = insightsFeatureForAction(r.action);
      if (!f || !inWindow.has(r.day)) continue;
      const s = features.get(f) ?? { actions: 0, llmCalls: 0 };
      s.actions += r.count;
      features.set(f, s);
    }
    for (const r of usage) {
      if (!inWindow.has(r.day)) continue;
      const s = features.get(r.feature) ?? { actions: 0, llmCalls: 0 };
      s.llmCalls += r.calls;
      features.set(r.feature, s);
      const m = models.get(r.model) ?? { tier: r.tier ?? 'standard', calls: 0, inputTokens: 0, outputTokens: 0, estimatedCost: 0 };
      m.calls += r.calls;
      m.inputTokens += r.inputTokens;
      m.outputTokens += r.outputTokens;
      m.estimatedCost += insightsEstimateCost(r.tier, r.inputTokens, r.outputTokens);
      models.set(r.model, m);
    }
    const roi = computeInsightsRoi(insightsFeatureCounts(actions, now, days), storedRoi(auth.workspace.settings));
    return {
      days,
      kpis,
      byFeature: [...features.entries()]
        .map(([feature, s]) => ({ feature, actions: s.actions, llmCalls: s.llmCalls }))
        .sort((a, b) => b.actions - a.actions || b.llmCalls - a.llmCalls),
      byModel: [...models.entries()]
        .map(([model, m]) => ({
          model, tier: m.tier, calls: m.calls, inputTokens: m.inputTokens, outputTokens: m.outputTokens,
          estimatedCost: Math.round(m.estimatedCost * 100) / 100,
        }))
        .sort((a, b) => b.calls - a.calls),
      roi,
      costIsEstimate: true,
    };
  }

  @Get('timeseries')
  async timeseries(@Auth() auth: AuthContext, @ZQuery(InsightsTimeseriesQuerySchema) query: z.infer<typeof InsightsTimeseriesQuerySchema>): Promise<InsightsSeriesDTO> {
    const days = clampInsightsDays(query.days, 30);
    const now = new Date();
    const { usage, actions } = await this.rows(auth, now, days);
    const spec: InsightsSpec = { metric: query.metric, groupBy: query.groupBy, period: periodFor(days), filters: { feature: null } };
    return this.series(auth, { spec, days, now, usage, actions });
  }

  @Get('users')
  async users(@Auth() auth: AuthContext, @ZQuery(InsightsDaysQuerySchema) query: z.infer<typeof InsightsDaysQuerySchema>): Promise<InsightsUserRowDTO[]> {
    const days = clampInsightsDays(query.days, 30);
    const now = new Date();
    const { usage, actions } = await this.rows(auth, now, days);
    const ids = uniqueUserIds(usage, actions);
    const labels = await loadUserLabels(auth.workspace.id, ids);
    return userTable(usage, actions, labels).slice(0, 50);
  }

  @Get('groups')
  async groups(@Auth() auth: AuthContext, @ZQuery(InsightsDaysQuerySchema) query: z.infer<typeof InsightsDaysQuerySchema>): Promise<InsightsGroupRowDTO[]> {
    const days = clampInsightsDays(query.days, 30);
    const now = new Date();
    const { usage, actions } = await this.rows(auth, now, days);
    return groupTable(usage, actions, await loadGroups(auth.workspace.id));
  }

  @Get('roi')
  roi(@Auth() auth: AuthContext): RoiSettings {
    return storedRoi(auth.workspace.settings) ?? DEFAULT_ROI_SETTINGS;
  }

  /** Merges the ROI block into workspaces.settings. Other settings keys are untouched. */
  @Put('roi')
  async updateRoi(@Auth() auth: AuthContext, @ZBody(RoiSettingsSchema) body: z.infer<typeof RoiSettingsSchema>): Promise<RoiSettings> {
    const next: RoiSettings = { ...body, currency: body.currency.toUpperCase() };
    await saveRoi(auth.workspace.id, next);
    await this.audit.log(auth, 'admin.settings', { type: 'workspace', id: auth.workspace.id }, {
      section: 'roi', hourlyRate: next.hourlyRate, currency: next.currency,
    });
    return next;
  }

  /**
   * Natural-language question → whitelisted spec (LLM) → fixed parameterised queries (here).
   * The model never supplies SQL. Its reply is validated, and an invalid reply falls back to the default spec.
   */
  @Post('ask')
  @HttpCode(200)
  async ask(@Auth() auth: AuthContext, @ZBody(AskInsightsSchema) body: z.infer<typeof AskInsightsSchema>): Promise<InsightsAskDTO> {
    const { spec, usedFallback } = await ai().interpretInsightsQuestion({
      workspaceId: auth.workspace.id,
      userId: auth.user.id,
      allowedModelTiers: auth.workspace.settings.allowedModelTiers,
      question: body.question,
    });
    const now = new Date();
    const days = INSIGHT_PERIOD_DAYS[spec.period];
    const { usage, actions } = await this.rows(auth, now, days);
    const series = await this.series(auth, { spec, days, now, usage, actions });
    const fallbackNote = usedFallback
      ? ' I could not map that question to a report, so this shows a default view. Try naming a metric, a period, or a grouping such as by feature, member or group.'
      : '';
    return {
      question: body.question,
      spec,
      usedFallback,
      answer: describeInsightsSeries(series) + fallbackNote,
      chart: { kind: series.groupBy === 'none' ? 'area' : 'bar', series },
    };
  }

  // ───────── helpers ─────────

  /** Aggregated usage and action rows for the last `days` days. */
  private async rows(auth: AuthContext, now: Date, days: number): Promise<{ usage: InsightsUsageRow[]; actions: InsightsActionRow[] }> {
    const since = new Date(now.getTime() - days * DAY_MS);
    const [usage, actions] = await Promise.all([
      loadUsageRows(auth.workspace.id, since),
      loadActionRows(auth.workspace.id, since),
    ]);
    return { usage, actions };
  }

  private async series(
    auth: AuthContext,
    a: { spec: InsightsSpec; days: number; now: Date; usage: InsightsUsageRow[]; actions: InsightsActionRow[] },
  ): Promise<InsightsSeriesDTO> {
    const userLabels = new Map<string, string>();
    if (a.spec.groupBy === 'user') {
      const labels = await loadUserLabels(auth.workspace.id, uniqueUserIds(a.usage, a.actions));
      for (const [id, l] of labels) userLabels.set(id, l.name || l.email);
    }
    return buildInsightsSeries({
      spec: a.spec,
      now: a.now,
      days: a.days,
      usage: a.usage,
      actions: a.actions,
      groups: a.spec.groupBy === 'group' ? await loadGroups(auth.workspace.id) : [],
      userLabels,
    });
  }
}

function uniqueUserIds(usage: InsightsUsageRow[], actions: InsightsActionRow[]): string[] {
  return [...new Set([...usage.map((r) => r.userId), ...actions.map((r) => r.userId)].filter((x): x is string => !!x))];
}

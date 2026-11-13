// Phase 2 — Insights (adoption analytics, admin only). Zod request schemas + response DTOs for this module.
import { z } from 'zod';

/** Metrics the server can compute. The model may only pick from this list. */
export const INSIGHT_METRICS = ['active_users', 'feature_actions', 'llm_calls', 'input_tokens', 'output_tokens', 'estimated_cost'] as const;
export type InsightMetric = (typeof INSIGHT_METRICS)[number];

export const INSIGHT_GROUP_BY = ['none', 'feature', 'user', 'group', 'model'] as const;
export type InsightGroupBy = (typeof INSIGHT_GROUP_BY)[number];

/** Product features that have a user-visible action (also used for the ROI calculator). */
export const INSIGHT_FEATURES = [
  'assist', 'grid', 'workflow', 'agent', 'contract', 'matter', 'watch',
  // Phase 13 — V: every feature with a user action counts (the walkthrough found these reported as 0).
  'chronology', 'research', 'citecheck', 'documents', 'translate', 'scan', 'intake', 'ask_legal',
] as const;
export type InsightFeature = (typeof INSIGHT_FEATURES)[number];

export const INSIGHT_PERIODS = ['7d', '30d', '90d', '365d'] as const;
export type InsightPeriod = (typeof INSIGHT_PERIODS)[number];
export const INSIGHT_PERIOD_DAYS: Record<InsightPeriod, number> = { '7d': 7, '30d': 30, '90d': 90, '365d': 365 };

/** The whitelisted query spec. The server runs fixed, parameterised queries for it; model text is never executed. */
export const InsightsSpecSchema = z.object({
  metric: z.enum(INSIGHT_METRICS),
  groupBy: z.enum(INSIGHT_GROUP_BY),
  period: z.enum(INSIGHT_PERIODS),
  filters: z.object({ feature: z.enum(INSIGHT_FEATURES).nullable() }),
});
export type InsightsSpec = z.infer<typeof InsightsSpecSchema>;

export const AskInsightsSchema = z.object({
  question: z.string().trim().min(3).max(500),
});

export const InsightsDaysQuerySchema = z.object({ days: z.string().max(4).optional() });
export const InsightsTimeseriesQuerySchema = z.object({
  metric: z.enum(INSIGHT_METRICS).default('feature_actions'),
  days: z.string().max(4).optional(),
  groupBy: z.enum(INSIGHT_GROUP_BY).default('none'),
});

/** Admin-set ROI assumptions. Stored under workspaces.settings.roi (see PUT /insights/roi). */
export const RoiSettingsSchema = z.object({
  hourlyRate: z.number().min(0).max(100_000),
  currency: z.string().trim().length(3).default('USD'),
  /** Minutes a person would have spent on one action without the tool. */
  minutesPerAction: z.object({
    assist: z.number().min(0).max(600),
    grid: z.number().min(0).max(600),
    workflow: z.number().min(0).max(600),
    agent: z.number().min(0).max(600),
    contract: z.number().min(0).max(600),
    matter: z.number().min(0).max(600),
    watch: z.number().min(0).max(600),
  }),
});
export type RoiSettings = z.infer<typeof RoiSettingsSchema>;

export const DEFAULT_ROI_SETTINGS: RoiSettings = {
  hourlyRate: 250,
  currency: 'USD',
  minutesPerAction: { assist: 6, grid: 20, workflow: 30, agent: 45, contract: 60, matter: 10, watch: 4 },
};

export interface InsightsKpisDTO {
  /** Distinct active people on the last day, 7 days and 30 days (independent of the period). */
  dau: number;
  wau: number;
  mau: number;
  activeUsers: number;
  featureActions: number;
  llmCalls: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
}

export interface InsightsRoiDTO {
  configured: boolean;
  currency: string;
  settings: RoiSettings;
  hoursSaved: number;
  value: number;
  byFeature: { feature: InsightFeature; actions: number; hours: number; value: number }[];
}

export interface InsightsOverviewDTO {
  days: number;
  kpis: InsightsKpisDTO;
  byFeature: { feature: string; actions: number; llmCalls: number }[];
  byModel: { model: string; tier: string; calls: number; inputTokens: number; outputTokens: number; estimatedCost: number }[];
  roi: InsightsRoiDTO;
  /** True when the estimated cost uses the built-in list prices (see PRICE_PER_MTOK in packages/ai). */
  costIsEstimate: true;
}

export interface InsightsSeriesDTO {
  spec: InsightsSpec;
  metric: InsightMetric;
  groupBy: InsightGroupBy;
  days: number;
  /** Series keys, e.g. feature names, user names, group names. A single 'all' series when groupBy is none. */
  series: { key: string; label: string }[];
  /** One row per day; each series key is a numeric column. */
  rows: ({ day: string } & Record<string, number | string>)[];
  totals: { key: string; label: string; value: number }[];
  /** Set when groupBy does not apply to the metric and was ignored. */
  note: string | null;
}

export interface InsightsUserRowDTO {
  userId: string;
  name: string;
  email: string;
  actions: number;
  llmCalls: number;
  tokens: number;
  estimatedCost: number;
  lastActiveAt: string | null;
}

export interface InsightsGroupRowDTO {
  groupId: string;
  name: string;
  members: number;
  activeMembers: number;
  actions: number;
  llmCalls: number;
  estimatedCost: number;
}

export interface InsightsAskDTO {
  question: string;
  spec: InsightsSpec;
  /** True when the question could not be mapped and a default spec was used. */
  usedFallback: boolean;
  answer: string;
  chart: { kind: 'area' | 'bar'; series: InsightsSeriesDTO };
}

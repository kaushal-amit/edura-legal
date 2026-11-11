// Phase 5 — Quality & evals: zod schemas and DTOs. Owned by the Quality agent (see docs/06-phase5-contracts.md).
import { z } from 'zod';

// ───────────────────────── Enums ─────────────────────────

/** Features that have a built-in golden set (eval_sets.feature). */
export const EVAL_FEATURES = ['assist', 'grid', 'contract_review', 'chronology'] as const;
export type EvalFeatureValue = (typeof EVAL_FEATURES)[number];

export const EVAL_MODES = ['live', 'batch'] as const;
export type EvalModeValue = (typeof EVAL_MODES)[number];

export const EVAL_RUN_STATUSES = ['queued', 'running', 'batch_pending', 'done', 'failed', 'cancelled'] as const;
export type EvalRunStatusValue = (typeof EVAL_RUN_STATUSES)[number];

/** Human labels for the feature names shown in the dashboard. */
export const EVAL_FEATURE_LABELS: Record<EvalFeatureValue, string> = {
  assist: 'Assist Q&A',
  grid: 'Grid extraction',
  contract_review: 'Contract review',
  chronology: 'Chronology facts',
};

// ───────────────────────── Requests ─────────────────────────

export const EvalEstimateQuerySchema = z.object({ mode: z.enum(EVAL_MODES).default('live') });

/**
 * Starting a run needs an explicit confirmation of the estimate the user saw. The server recomputes the
 * estimate and refuses (409) when it differs, so a stale or changed price is never confirmed by accident.
 */
export const EvalStartSchema = z.object({
  setId: z.string().uuid(),
  mode: z.enum(EVAL_MODES).default('live'),
  confirmEstimateUsd: z.number().min(0).max(100_000),
  confirm: z.literal(true),
});
export type EvalStartInput = z.infer<typeof EvalStartSchema>;

export const EvalRunsQuerySchema = z.object({
  setId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const EvalDashboardQuerySchema = z.object({ days: z.coerce.number().int().min(1).max(365).default(90) });

// ───────────────────────── DTOs ─────────────────────────

export interface EvalRubricLevel { level: number; anchor: string }
export interface EvalRubricCriterionDTO { id: string; title: string; question: string; levels: EvalRubricLevel[] }

export interface EvalSetRunSummaryDTO { id: string; status: EvalRunStatusValue; mode: EvalModeValue; createdAt: string }

export interface EvalSetDTO {
  id: string;
  slug: string;
  feature: EvalFeatureValue;
  name: string;
  description: string;
  version: number;
  /** True for the built-in golden sets shipped in code (workspaceId null). */
  builtIn: boolean;
  caseCount: number;
  lastRun: EvalSetRunSummaryDTO | null;
}

export interface EvalCaseDTO {
  id: string;
  ordinal: number;
  input: Record<string, unknown>;
  expected: Record<string, unknown>;
  rubric: EvalRubricCriterionDTO[];
  fixtures: { name: string; chars: number }[];
}

export interface EvalEstimateDTO {
  setId: string;
  slug: string;
  mode: EvalModeValue;
  cases: number;
  /** Estimated total in USD at list prices (batch judging at 50%). */
  estimateUsd: number;
  perCaseUsd: number;
  /** True when the server runs the deterministic mock (no real charges). */
  mockMode: boolean;
  models: Record<string, string>;
  /** Plain-language assumptions behind the estimate. */
  assumptions: string[];
}

export interface EvalRegressionDTO { metric: string; previous: number; current: number; delta: number }

export interface EvalTotalsDTO {
  cases: number;
  passed: number;
  /** Mean of each deterministic metric and of each rubric criterion (rubric_<id>), 0..1. */
  metrics: Record<string, number>;
  primaryMetric: string | null;
  primaryValue: number | null;
  judged: number;
  judgeCached: number;
  /** Set when a previous completed run of the same set exists. */
  previousRunId: string | null;
  regressions: EvalRegressionDTO[];
}

export interface EvalRunDTO {
  id: string;
  setId: string;
  setSlug: string;
  setName: string;
  feature: EvalFeatureValue;
  status: EvalRunStatusValue;
  mode: EvalModeValue;
  models: Record<string, unknown>;
  totals: Partial<EvalTotalsDTO>;
  estimateUsd: number | null;
  costUsd: number | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  startedBy: string | null;
  progress: { done: number; total: number };
  mockMode: boolean;
}

export interface EvalResultDTO {
  id: string;
  caseId: string;
  ordinal: number;
  input: Record<string, unknown>;
  expected: Record<string, unknown>;
  /** The feature's answer: markdown text, cell values, labels or facts, depending on the feature. */
  output: Record<string, unknown>;
  scores: Record<string, unknown>;
  judge: { model?: string; rationale?: string; cached?: boolean; pending?: boolean; criteria?: { id: string; level: number; rationale: string }[]; error?: string };
  passed: boolean | null;
  durationMs: number | null;
  costUsd: number | null;
  error: string | null;
}

export interface EvalRunDetailDTO extends EvalRunDTO {
  results: EvalResultDTO[];
  rubric: EvalRubricCriterionDTO[];
}

export interface EvalDashboardRunDTO {
  runId: string;
  setSlug: string;
  createdAt: string;
  mode: EvalModeValue;
  status: EvalRunStatusValue;
  primaryMetric: string | null;
  primaryValue: number | null;
  passRate: number | null;
  costUsd: number | null;
}

export interface EvalDashboardDTO {
  days: number;
  mockMode: boolean;
  features: { feature: EvalFeatureValue; label: string; runs: EvalDashboardRunDTO[] }[];
  /** The latest completed run per set, with its diff against the run before it. */
  latestDiffs: { setSlug: string; runId: string; previousRunId: string | null; regressions: EvalRegressionDTO[]; metrics: Record<string, number> }[];
  usage: {
    byModel: { model: string; tier: string | null; calls: number; inputTokens: number; outputTokens: number; estimatedCostUsd: number }[];
    byFeature: { feature: string; calls: number; inputTokens: number; outputTokens: number; estimatedCostUsd: number }[];
    totalEstimatedCostUsd: number;
  };
}

// ───────────────────────── Live progress (SSE on channel.evalRun(runId)) ─────────────────────────

export type EvalStreamEvent =
  | { type: 'eval.progress'; runId: string; done: number; total: number; caseId?: string; status?: EvalRunStatusValue }
  | { type: 'eval.result'; runId: string; caseId: string; passed: boolean | null; scores: Record<string, unknown>; error?: string | null }
  | { type: 'eval.status'; runId: string; status: EvalRunStatusValue; error?: string | null };

/** Plain-language names for the metrics the runner records. */
export const EVAL_METRIC_LABELS: Record<string, string> = {
  fact_recall: 'Fact recall',
  source_recall: 'Source recall',
  exact_quote_rate: 'Exact quotes',
  verification_rate: 'Verified citations',
  extraction_accuracy: 'Extraction accuracy',
  quote_exact_rate: 'Exact quotes',
  label_accuracy: 'Label accuracy',
  clause_exact_rate: 'Exact clauses',
  fact_precision: 'Fact precision',
  pass_rate: 'Pass rate',
};

/** Label for a metric name, including rubric criteria (rubric_<id>). */
export function evalMetricLabel(name: string): string {
  if (name.startsWith('rubric_')) return `Rubric: ${name.slice('rubric_'.length).replace(/_/g, ' ')}`;
  return EVAL_METRIC_LABELS[name] ?? name.replace(/_/g, ' ');
}

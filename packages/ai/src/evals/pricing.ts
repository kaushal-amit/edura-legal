import type { EvalFeatureValue } from '@edura/shared';
import { INSIGHT_PRICE_PER_MTOK } from '../insights/metrics.js';
import type { ModelTier } from '@edura/shared';

/** USD for a number of input and output tokens at list price for a tier. Estimates only. */
export function usdForTokens(tier: string | null | undefined, inputTokens: number, outputTokens: number): number {
  const t = (tier && tier in INSIGHT_PRICE_PER_MTOK ? tier : 'standard') as keyof typeof INSIGHT_PRICE_PER_MTOK;
  const p = INSIGHT_PRICE_PER_MTOK[t];
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

/** Message Batches are billed at 50% of the standard price. */
export const BATCH_DISCOUNT = 0.5;

/**
 * Planning numbers for the cost estimate, per model call. They are deliberately round and conservative.
 * The estimate is shown before a run and must be confirmed; the recorded cost comes from usage.
 */
export const JUDGE_CALL = { tier: 'deep' as ModelTier, inputTokens: 3_500, outputTokens: 700 };

export interface FeatureCallPlan { tier: ModelTier; inputTokens: number; outputTokens: number }

/** Calls one case makes, per feature, for the estimate. `units` is columns, rules or document windows. */
export const FEATURE_CALL: Record<EvalFeatureValue, FeatureCallPlan & { callsPerUnit: number; unitLabel: string }> = {
  assist: { tier: 'standard', inputTokens: 9_000, outputTokens: 1_200, callsPerUnit: 2, unitLabel: 'questions' },
  grid: { tier: 'standard', inputTokens: 2_500, outputTokens: 400, callsPerUnit: 1, unitLabel: 'columns' },
  contract_review: { tier: 'standard', inputTokens: 3_500, outputTokens: 500, callsPerUnit: 1, unitLabel: 'rules' },
  chronology: { tier: 'standard', inputTokens: 6_000, outputTokens: 2_500, callsPerUnit: 1, unitLabel: 'windows' },
};

export interface EstimateCase { units: number }

/** Estimated USD for one case of a feature, including its judge call (halved in batch mode). */
export function estimateCaseUsd(feature: EvalFeatureValue, units: number, mode: 'live' | 'batch'): number {
  const plan = FEATURE_CALL[feature];
  const featureUsd = usdForTokens(plan.tier, plan.inputTokens, plan.outputTokens) * plan.callsPerUnit * Math.max(1, units);
  const judgeUsd = usdForTokens(JUDGE_CALL.tier, JUDGE_CALL.inputTokens, JUDGE_CALL.outputTokens) * (mode === 'batch' ? BATCH_DISCOUNT : 1);
  return round4(featureUsd + judgeUsd);
}

/** Four decimals, the precision stored in the database. */
function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

// Phase 5 — Quality & evals: AI functions. Owned by the Quality agent (see docs/06-phase5-contracts.md).
// The golden sets live in src/evals/**. The API controller and the worker handler call these functions.
export { BUILT_IN_SETS } from '../evals/sets/index.js';
export { ensureBuiltInSets as ensureEvalBuiltInSets } from '../evals/builtin.js';
export {
  estimateEvalRun, startEvalRun, cancelEvalRun, runEvalRun, pollEvalBatch, pollEvalBatches, listEvalRuns, getEvalRunDetail,
  listEvalSetsView, evalDashboard, computeEvalTotals, diffEvalMetrics, EVAL_PRIMARY_METRIC, EVAL_PASS_THRESHOLD,
} from '../evals/runner.js';
export type { EvalEmit, EvalStartResult } from '../evals/runner.js';
export {
  setEvalBatchClientForTesting, getEvalBatchClient, AnthropicBatchClient as EvalAnthropicBatchClient,
  MockBatchClient as EvalMockBatchClient,
} from '../evals/batch.js';
export type { EvalBatchClient, EvalBatchRequest, EvalBatchResultItem } from '../evals/batch.js';
export { estimateCaseUsd as evalEstimateCaseUsd, usdForTokens as evalUsdForTokens } from '../evals/pricing.js';
export type { EvalFixture, EvalCaseDef, EvalSetDef } from '../evals/types.js';

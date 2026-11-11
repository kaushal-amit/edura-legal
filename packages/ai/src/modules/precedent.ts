// Phase 4 — Precedent bank: AI and DB functions. Implementation lives in packages/ai/src/precedent/.
export { extractPrecedents } from '../precedent/extract.js';
export type { ExtractResult } from '../precedent/extract.js';
export { recommendPlaybookChanges, proposeRecommendations, proposalFor } from '../precedent/recommend.js';
export type { RecommendationCandidate, RecommendationPosition } from '../precedent/recommend.js';
export { benchmarkFinding, verdictFor, findingValue, VERDICT_LABELS } from '../precedent/benchmark.js';
export type { BenchmarkFindingInput, PrecedentPositionRow } from '../precedent/benchmark.js';
export { buildPortfolio, median } from '../precedent/portfolio.js';
export type {
  PortfolioContract, PortfolioFinding, PortfolioInput, PortfolioObligation, PortfolioPosition, PortfolioVersion,
} from '../precedent/portfolio.js';
export { normalizeTerm, topicForRuleTitle, ruleSlug, positionSummary, TOPIC_UNITS } from '../precedent/terms.js';
export type { TermValue } from '../precedent/terms.js';

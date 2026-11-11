// Phase 4 — Research & citator: AI functions. Owned by the Research & citator agent (see docs/05-phase4-contracts.md).
// Implementation lives in packages/ai/src/research/ and packages/ai/src/citator/.
export {
  availableResearchSources, generateResearchPlan, mockResearchPlan, normalizeResearchPlan, keyTerms as researchKeyTerms, RESEARCH_SOURCE_NAMES,
} from '../research/plan.js';
export {
  conductResearch, defaultResearchSearcher, executeResearchRun, failResearchRun, mockResearchReport, planResearchRun, researchMeta, resolveBudget as resolveResearchBudget,
} from '../research/run.js';
export type { ConductResearchInput, ConductResearchOutcome, ResearchJobOptions, ResearchSearcher } from '../research/run.js';
export { RESEARCH_PLAN_SYSTEM, RESEARCH_REPORT_SYSTEM, RESEARCH_FOLLOWUP_SYSTEM, researchPlanSchema, researchFollowUpSchema } from '../research/prompts.js';

export { extractCaseCitations, caseNameBefore, canonicalReporter, normalizeCitation, US_REPORTERS } from '../citator/extract.js';
export type { RegexCitation } from '../citator/extract.js';
export { findReferencePassage, referencePatterns } from '../citator/passages.js';
export type { CitedCaseRef, ReferencePassage } from '../citator/passages.js';
export { classifyTreatments, heuristicTreatment, CITATOR_TREATMENT_SCHEMA, CITATOR_TREATMENT_SYSTEM } from '../citator/treatment.js';
export { aggregateTreatments, courtRank, emptyCounts as emptyTreatmentCounts } from '../citator/flag.js';
export { checkCitations, memoryTreatmentCache } from '../citator/check.js';
export type {
  CachedTreatment, CheckCitationsOptions, CheckCitationsOutcome, CiteCheckProgress, CitatorClient, TreatmentCache,
} from '../citator/check.js';
export { runCiteCheck, failCiteCheck, dbTreatmentCache, defaultCitatorClient, citeCheckSourceText } from '../citator/run.js';
export type { RunCiteCheckOptions } from '../citator/run.js';

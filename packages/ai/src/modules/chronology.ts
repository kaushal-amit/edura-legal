// Phase 3 — Facts & Chronologies: AI functions. Owned by the Facts & Chronologies agent (see docs/04-phase3-contracts.md).
// Implementation lives in packages/ai/src/chronology/.
export {
  normalizeChronologyDate, detectChronologyDate, sameChronologyPeriod,
} from '../chronology/dates.js';
export type { NormalizedChronologyDate, DetectedDate as ChronologyDetectedDate } from '../chronology/dates.js';
export {
  validateChronologyQuote, chunkForSpan as chronologyChunkForSpan, chronologyWindows, descriptionSimilarity as chronologyDescriptionSimilarity,
  normalizeEntityName as normalizeChronologyEntityName, detectPeople as detectChronologyPeople,
  detectOrganizations as detectChronologyOrganizations, findChronologyText,
} from '../chronology/text.js';
export {
  isDuplicateChronologyFact, mergeChronologyDuplicates, chronologyInconsistencyHints, inconsistencyKey as chronologyInconsistencyKey,
} from '../chronology/merge.js';
export type {
  MergeableFact as ChronologyMergeableFact, HintFact as ChronologyHintFact, InconsistencyHint as ChronologyInconsistencyHint,
} from '../chronology/merge.js';
export { extractChronologyFacts, mockChronologyFacts, validateChronologyFacts } from '../chronology/extract.js';
export type { RawChronologyFact, ExtractedChronologyFact } from '../chronology/extract.js';
export {
  clusterChronologyEntities, resolveChronologyEntities, suggestChronologyIssues, mockChronologyIssues, detectChronologyInconsistencies,
} from '../chronology/analyze.js';
export type { EntityCluster as ChronologyEntityCluster } from '../chronology/analyze.js';
export { generateChronologyDraft, mockChronologyDraft } from '../chronology/drafts.js';
export type { ChronologyDraftResult } from '../chronology/drafts.js';
export { buildChronologyCsv, buildChronologyDocx, CHRONOLOGY_CSV_HEADER } from '../chronology/export.js';
export type { ChronologyExportRow, ChronologyExportSource } from '../chronology/export.js';
export {
  runChronologyExtraction, runChronologyAnalysis, draftChronology, bumpChronologyFactsVersion, setChronologyStatus,
  chronologyCitationForQuote, chronologyPassages, CHRONOLOGY_LLM_CONCURRENCY,
} from '../chronology/run.js';
export type { ChronologyExtractionOutcome, ChronologyAnalysisOutcome } from '../chronology/run.js';
export {
  CHRONOLOGY_EXTRACT_SCHEMA, CHRONOLOGY_ENTITIES_SCHEMA, CHRONOLOGY_ISSUES_SCHEMA, CHRONOLOGY_INCONSISTENCY_SCHEMA,
} from '../chronology/prompts.js';

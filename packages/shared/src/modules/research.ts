// Phase 4 — Research & citator: zod schemas and DTOs. Owned by the Research & citator agent (see docs/05-phase4-contracts.md).
import { z } from 'zod';
import type { Citation } from '../citations.js';
import { KNOWLEDGE_SOURCE_IDS, type KnowledgeSourceId } from '../enums.js';
import type { CiteCheckSummary, CiteJurisdiction, CitePropositionCheck } from './caselaw-p14.js'; // Phase 14 — P3

// ───────────────────────── Research runs ─────────────────────────

export const RESEARCH_STATUSES = ['planning', 'awaiting_approval', 'running', 'done', 'failed', 'cancelled'] as const;
export type ResearchStatusValue = (typeof RESEARCH_STATUSES)[number];

/** Where a planned search runs: a public knowledge source, or the selected Vault projects. */
export const RESEARCH_SOURCE_IDS = [...KNOWLEDGE_SOURCE_IDS, 'vault'] as const;
export type ResearchSourceId = KnowledgeSourceId | 'vault';

/** Suggested jurisdictions (free text up to 40 characters is accepted). */
export const RESEARCH_JURISDICTIONS = ['US', 'US federal', 'US state', 'UK', 'EU', 'International'] as const;

export interface ResearchBudget {
  /** Total searches (planned + follow-ups). */
  maxSearches: number;
  /** Total LLM tokens (input + output) for planning and follow-ups; the report is always written. */
  maxTokens: number;
}
export const RESEARCH_DEFAULT_BUDGET: ResearchBudget = { maxSearches: 12, maxTokens: 120_000 };
export const RESEARCH_MAX_BUDGET: ResearchBudget = { maxSearches: 40, maxTokens: 400_000 };
export const RESEARCH_MAX_STEPS = 8;
export const RESEARCH_MAX_SEARCHES_PER_STEP = 6;

export const ResearchBudgetSchema = z.object({
  maxSearches: z.number().int().min(1).max(RESEARCH_MAX_BUDGET.maxSearches),
  maxTokens: z.number().int().min(5_000).max(RESEARCH_MAX_BUDGET.maxTokens),
});

export const CreateResearchRunSchema = z.object({
  question: z.string().trim().min(3).max(4000),
  jurisdictions: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  sources: z.array(z.enum(KNOWLEDGE_SOURCE_IDS)).max(KNOWLEDGE_SOURCE_IDS.length).default([]),
  projectIds: z.array(z.string().uuid()).max(20).default([]),
  budget: ResearchBudgetSchema.partial().optional(),
});
export type CreateResearchRunInput = z.infer<typeof CreateResearchRunSchema>;

export const ResearchPlanEditSchema = z.array(z.object({
  id: z.string().max(20).optional(),
  question: z.string().trim().min(1).max(1000),
  searches: z.array(z.object({
    id: z.string().max(20).optional(),
    source: z.enum(RESEARCH_SOURCE_IDS),
    query: z.string().trim().min(1).max(500),
  })).max(RESEARCH_MAX_SEARCHES_PER_STEP),
})).min(1).max(RESEARCH_MAX_STEPS);
export type ResearchPlanEdit = z.infer<typeof ResearchPlanEditSchema>;

export const UpdateResearchPlanSchema = z.object({
  plan: ResearchPlanEditSchema,
  budget: ResearchBudgetSchema.partial().optional(),
});
/** Approve the plan (optionally saving an edited plan / budget at the same time). */
export const ApproveResearchSchema = z.object({
  plan: ResearchPlanEditSchema.optional(),
  budget: ResearchBudgetSchema.partial().optional(),
});

export type ResearchSearchStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed';
export interface ResearchSearch {
  id: string;
  source: ResearchSourceId;
  query: string;
  status: ResearchSearchStatus;
  resultCount: number | null;
  /** Generated after reading the first results. */
  followUp: boolean;
  /** Why a search was skipped or failed ("CourtListener needs a token"). */
  note: string | null;
}
export interface ResearchPlanStep {
  id: string;
  question: string;
  searches: ResearchSearch[];
  status: 'pending' | 'running' | 'done';
}

export interface ResearchUsage { searches: number; inputTokens: number; outputTokens: number }

export interface ResearchRunSummaryDTO {
  id: string;
  title: string;
  question: string;
  status: ResearchStatusValue;
  jurisdictions: string[];
  sources: KnowledgeSourceId[];
  projectIds: string[];
  searchCount: number;
  citationCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchRunDTO extends ResearchRunSummaryDTO {
  plan: ResearchPlanStep[];
  report: string | null;
  citations: Citation[];
  error: string | null;
  budget: ResearchBudget;
  usage: ResearchUsage;
  threadId: string | null;
  /** Limits that applied ("CourtListener needs a token: case-law searches were skipped"). */
  notes: string[];
  projects: { id: string; name: string }[];
  /** Latest cite check of the report, if any. */
  citeCheckId: string | null;
}

export interface ResearchSourceStatusDTO {
  id: KnowledgeSourceId;
  name: string;
  jurisdiction: string;
  enabled: boolean;
  configured: boolean;
  /** Reachable from this deployment right now (checked at most every 10 minutes). */
  reachable?: boolean;
  /** Why it is not reachable, in plain English. */
  issue?: string | null;
}
export interface ResearchConfigDTO {
  /** CourtListener token present: case-law search and citation resolution work. */
  courtListenerConfigured: boolean;
  sources: ResearchSourceStatusDTO[];
  defaultBudget: ResearchBudget;
  maxBudget: ResearchBudget;
}

export type ResearchStreamEvent =
  | { type: 'research.status'; runId: string; status: ResearchStatusValue; error?: string | null }
  | { type: 'research.plan'; runId: string; plan: ResearchPlanStep[] }
  | { type: 'research.step'; runId: string; stepId: string; search: ResearchSearch; usage?: ResearchUsage }
  | { type: 'research.delta'; runId: string; text: string };

export const RESEARCH_STATUS_LABELS: Record<ResearchStatusValue, string> = {
  planning: 'Planning', awaiting_approval: 'Awaiting approval', running: 'Researching', done: 'Done', failed: 'Failed', cancelled: 'Cancelled',
};

// ───────────────────────── Citator ─────────────────────────

export const CASE_TREATMENTS = ['followed', 'distinguished', 'criticized', 'questioned', 'limited', 'overruled', 'cited', 'unknown'] as const;
export type CaseTreatmentValue = (typeof CASE_TREATMENTS)[number];

export const CASE_TREATMENT_LABELS: Record<CaseTreatmentValue, string> = {
  followed: 'Followed', distinguished: 'Distinguished', criticized: 'Criticized', questioned: 'Questioned', limited: 'Limited',
  overruled: 'Overruled / abrogated', cited: 'Cited (neutral)', unknown: 'Unclear',
};

export const CITE_FLAGS = ['red', 'amber', 'green', 'grey'] as const;
export type CiteFlag = (typeof CITE_FLAGS)[number];
export const CITE_FLAG_LABELS: Record<CiteFlag, string> = {
  red: 'Negative treatment', amber: 'Caution', green: 'Followed', grey: 'No data',
};

/** Shown with every treatment and flag: they are model assessments of the citing passages, not an authoritative citator. */
export const CITATOR_AI_NOTE = 'AI-assessed from the citing passages shown. Not an authoritative citator: read the passages and check before relying on a case.';
// Phase 14 — F1: no environment-variable names in user-facing text (the setup detail is in the admin settings help).
export const CITATOR_TOKEN_NOTE = 'Case law is not connected in this workspace, so citations were found by pattern only and could not be resolved or checked for treatment. An admin can connect CourtListener (free) to turn this on.';
/** Default cap on citing opinions fetched per case (most recent first). */
export const CITATOR_DEFAULT_CITING_CAP = 25;
/** Cases whose treatment is checked per cite check. */
export const CITATOR_MAX_CASES = 30;

export const CITE_CHECK_SOURCE_KINDS = ['text', 'file', 'message', 'research'] as const;
export type CiteCheckSourceKind = (typeof CITE_CHECK_SOURCE_KINDS)[number];

export const CreateCiteCheckSchema = z.object({
  sourceKind: z.enum(CITE_CHECK_SOURCE_KINDS),
  /** For sourceKind 'text'. */
  text: z.string().max(200_000).optional(),
  /** File, message or research run id. */
  sourceId: z.string().uuid().optional(),
  title: z.string().trim().max(200).optional(),
}).refine((v) => (v.sourceKind === 'text' ? !!v.text?.trim() : !!v.sourceId), { message: 'Give the text, or the id of the file, message or research run' });
export type CreateCiteCheckInput = z.infer<typeof CreateCiteCheckSchema>;

// Phase 14 — P3: 'not_covered' = a UK or EU citation (CourtListener covers US case law only).
export type CiteResolution = 'resolved' | 'not_found' | 'ambiguous' | 'invalid' | 'unresolved' | 'rate_limited' | 'error' | 'not_covered';

export interface CiteCheckEvidence {
  citingOpinionId: string;
  caseName: string;
  court: string;
  date: string | null;
  url: string;
  treatment: CaseTreatmentValue;
  /** The citing passage (exact text of the citing opinion) the treatment rests on. */
  passage: string;
  reason: string;
  /** Came from the treatment cache. */
  cached: boolean;
}

export interface CiteCheckCase {
  clusterId: string;
  opinionId: string | null;
  caseName: string;
  court: string;
  courtId: string;
  dateFiled: string | null;
  url: string;
  citations: string[];
}

export interface CiteCheckResult {
  key: string;
  /** The citation as written in the source text. */
  citation: string;
  normalized: string;
  start: number;
  end: number;
  occurrences: number;
  /** Case name / year found next to the citation in the text, if any. */
  caseName: string | null;
  year: string | null;
  resolver: 'courtlistener' | 'regex';
  resolution: CiteResolution;
  note: string | null;
  case: CiteCheckCase | null;
  candidates: { caseName: string; url: string; citation: string }[];
  flag: CiteFlag;
  flagReason: string;
  counts: Record<CaseTreatmentValue, number>;
  /** Citing opinions in the graph (null when unknown). */
  citingTotal: number | null;
  citingChecked: number;
  evidence: CiteCheckEvidence[];
  // Phase 14 — P3
  jurisdiction?: CiteJurisdiction;
  /** Parallel citations of the same decision ("[2016] AC 1172" next to "[2015] UKSC 11"). */
  parallel?: string[];
  /** The proposition the document attributes to this authority, checked against the source text when available. */
  proposition?: CitePropositionCheck | null;
}

export type CiteCheckStatusValue = 'queued' | 'running' | 'done' | 'failed';

export interface CiteCheckSummaryDTO {
  id: string;
  sourceKind: CiteCheckSourceKind;
  sourceId: string | null;
  title: string;
  status: CiteCheckStatusValue;
  counts: Record<CiteFlag, number>;
  total: number;
  createdAt: string;
  updatedAt: string;
}

export interface CiteCheckDTO extends CiteCheckSummaryDTO {
  results: CiteCheckResult[];
  error: string | null;
  tokenConfigured: boolean;
  notes: string[];
  citingCap: number;
  aiNote: string;
  /** Phase 14 — P3: found / checked / could not be checked. */
  summary?: CiteCheckSummary;
}

export interface CitatorConfigDTO {
  courtListenerConfigured: boolean; citingCap: number; maxCases: number; tokenNote: string; aiNote: string;
  /** Phase 14 — P3: where the case-law connection comes from (workspace token, server default, none). */
  caseLawOrigin?: 'workspace' | 'instance' | 'none';
}

export type CiteCheckStreamEvent =
  | { type: 'citecheck.status'; checkId: string; status: CiteCheckStatusValue; error?: string | null }
  | { type: 'citecheck.progress'; checkId: string; done: number; total: number; label: string }
  | { type: 'citecheck.result'; checkId: string; result: CiteCheckResult };

// Phase 8 - H: organisation context, playbook interview, Watch gap analysis and feed catalogue, matter facts.
import { z } from 'zod';
import type { Citation } from '../citations.js';

// ---------- Organisation context ----------

export const ORG_CONTEXT_MAX_SECTIONS = 12;
export const ORG_CONTEXT_SECTION_MAX_CHARS = 6000;

/** The sections an admin starts from. Keys are stable so the prompt block and the editor agree. */
export const ORG_CONTEXT_TEMPLATE: { key: string; title: string; hint: string }[] = [
  { key: 'priorities', title: 'Priorities', hint: 'What the legal team is focused on this year and what the business cares about most.' },
  { key: 'standard_positions', title: 'Standard negotiating positions', hint: 'The positions we take by default (liability caps, governing law, payment terms, data protection).' },
  { key: 'risk_appetite', title: 'Risk appetite', hint: 'Where we are relaxed and where we never compromise.' },
  { key: 'approval_thresholds', title: 'Approval thresholds', hint: 'Who must approve what: contract value, liability, unusual terms.' },
];

export const OrgContextSectionSchema = z.object({
  key: z.string().trim().min(1).max(60).regex(/^[a-z0-9_-]+$/i, 'Use letters, numbers, dashes and underscores'),
  title: z.string().trim().min(1).max(120),
  body: z.string().max(ORG_CONTEXT_SECTION_MAX_CHARS),
});
export type OrgContextSectionInput = z.infer<typeof OrgContextSectionSchema>;

export const UpdateOrgContextSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  sections: z.array(OrgContextSectionSchema).max(ORG_CONTEXT_MAX_SECTIONS).optional(),
  enabled: z.boolean().optional(),
  /** A short note saved with the version. */
  note: z.string().trim().max(300).optional(),
}).refine((v) => new Set((v.sections ?? []).map((s) => s.key)).size === (v.sections ?? []).length, { message: 'Section keys must be unique' });
export type UpdateOrgContextInput = z.infer<typeof UpdateOrgContextSchema>;

export interface OrgContextDTO {
  /** False until an admin saves the first version. */
  exists: boolean;
  title: string;
  sections: OrgContextSectionInput[];
  enabled: boolean;
  version: number;
  updatedAt: string | null;
  updatedByName: string | null;
  template: typeof ORG_CONTEXT_TEMPLATE;
}

export interface OrgContextVersionDTO {
  version: number;
  title: string;
  sections: OrgContextSectionInput[];
  note: string;
  createdAt: string;
  createdByName: string | null;
}

// ---------- Playbook builder: guided interview ----------

export const StartInterviewSchema = z.object({
  /** Extra topics to ask about (otherwise derived from the contract type and the current draft). */
  topics: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
});

export const AnswerInterviewSchema = z.object({
  answers: z.array(z.object({ questionId: z.string().trim().min(1).max(40), answer: z.string().max(3000) })).min(1).max(40),
});

export interface InterviewQuestionDTO { id: string; topic: string; question: string; hint: string }
export interface InterviewDTO {
  id: string;
  sessionId: string;
  status: 'open' | 'converted';
  questions: InterviewQuestionDTO[];
  answers: { questionId: string; answer: string }[];
}

// ---------- Watch: gap analysis and feed catalogue ----------

export interface WatchGapFindingDTO {
  kind: 'gap' | 'covered' | 'conflict';
  statement: string;
  citations: Citation[];
}
export interface WatchGapAnalysisDTO {
  matchId: string;
  status: 'none' | 'pending' | 'done' | 'failed' | 'skipped';
  summary: string;
  findings: WatchGapFindingDTO[];
  /** Names of the projects that were searched. */
  projects: { id: string; name: string }[];
  ranAt: string | null;
  error: string | null;
}

export const WATCH_CATALOGUE_REGIONS = ['US', 'EU', 'UK', 'Other'] as const;

export interface WatchCatalogueEntryDTO {
  key: string;
  name: string;
  regulator: string;
  jurisdiction: string;
  url: string;
  kind: 'rss' | 'atom' | 'federal_register' | 'json';
  description: string;
  /** The workspace feed created from this entry, when an admin has enabled it. */
  feedId: string | null;
  enabled: boolean;
}

// ---------- Matter facts ----------

export interface MatterFactDTO {
  id: string;
  dateIso: string | null;
  dateText: string;
  description: string;
  significance: string;
  status: 'proposed' | 'accepted' | 'rejected';
  chronologyIds: string[];
  chronologyNames: string[];
  factCount: number;
  citations: Citation[];
  changeVersion: number;
}

export interface MatterFactDependentDTO {
  id: string;
  kind: 'chronology_draft' | 'memo' | 'other';
  title: string;
  resourceType: string;
  resourceId: string;
  subId: string;
  outdated: boolean;
  outdatedReason: string | null;
  outdatedAt: string | null;
  link: string;
}

export interface MatterFactsDTO {
  matterId: string;
  facts: MatterFactDTO[];
  counts: { accepted: number; proposed: number; rejected: number };
  chronologies: { id: string; name: string; status: string; factCount: number }[];
  dependents: MatterFactDependentDTO[];
  outdatedCount: number;
}

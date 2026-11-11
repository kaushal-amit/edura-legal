// Phase 7 — D (playbook review upgrades): zod schemas, DTOs and pure helpers shared by the API, the AI
// package, the worker and the web app. Review parameters (D1), rule structure (D2), review modes and
// per-rule follow-ups (D3), the review memo (D4), the playbook builder (D5), playbook roles (D6) and the
// Word add-in additions (D7).
import { z } from 'zod';
import { ADDIN_EDIT_SCOPES, ADDIN_MAX_TEXT_CHARS } from './addin.js';
import type { CustomAgentInputField } from './agent-builder.js';
import {
  PLAYBOOK_SEVERITIES,
  type ContractFindingLabel, type PlaybookDTO, type PlaybookRuleDTO, type PlaybookSeverity,
} from './contracts.js';

// ───────────────────────── D1: review parameters ─────────────────────────

export const REVIEW_STRICTNESS = ['strict', 'balanced', 'lenient'] as const;
export type ReviewStrictness = (typeof REVIEW_STRICTNESS)[number];

/** Whose paper the draft is: our own form, the counterparty's, or not known. */
export const REVIEW_PAPER = ['ours', 'theirs', 'unknown'] as const;
export type ReviewPaper = (typeof REVIEW_PAPER)[number];

/** full = classify every rule and propose redlines; redline_only = an already negotiated draft: only fix what is still unacceptable. */
export const REVIEW_MODES = ['full', 'redline_only'] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

export const REVIEW_MAX_PRECEDENTS = 5;

export const ReviewParamsSchema = z.object({
  /** The party we represent, as named in the contract (e.g. "Customer", "Contoso Legal LLP"). */
  party: z.string().trim().max(200).default(''),
  paper: z.enum(REVIEW_PAPER).default('unknown'),
  /** Negotiation round: 1 = first turn of the draft. */
  round: z.number().int().min(1).max(50).default(1),
  strictness: z.enum(REVIEW_STRICTNESS).default('balanced'),
  /** Vault files with agreed precedent wording, consulted for every rule. */
  precedentFileIds: z.array(z.string().uuid()).max(REVIEW_MAX_PRECEDENTS).default([]),
});
export type ReviewParams = z.infer<typeof ReviewParamsSchema>;

export const DEFAULT_REVIEW_PARAMS: ReviewParams = { party: '', paper: 'unknown', round: 1, strictness: 'balanced', precedentFileIds: [] };

/** Parameters stored in contracts.metadata.reviewParams (lenient read: bad values fall back to defaults). */
export function readReviewParams(raw: unknown): ReviewParams {
  const r = ReviewParamsSchema.safeParse(raw ?? {});
  return r.success ? r.data : { ...DEFAULT_REVIEW_PARAMS };
}

export function readReviewMode(raw: unknown): ReviewMode {
  return raw === 'redline_only' ? 'redline_only' : 'full';
}

// ───────────────────────── D2: rule structure ─────────────────────────

export const RuleFallbackSchema = z.object({
  position: z.string().trim().min(1).max(2000),
  /** When the fallback may be offered (conditions, approvals). */
  note: z.string().trim().max(1000).default(''),
});
export type RuleFallback = z.infer<typeof RuleFallbackSchema>;

export const RuleUnacceptableSchema = z.object({
  deviation: z.string().trim().min(1).max(1000),
  /** Why it is unacceptable (shown to reviewers, given to the model). */
  reason: z.string().trim().max(1000).default(''),
});
export type RuleUnacceptable = z.infer<typeof RuleUnacceptableSchema>;

/** A clause of an uploaded template / precedent that a rule was drafted from (playbook builder). */
export const RuleSourceCitationSchema = z.object({
  sourceId: z.string().max(64),
  fileId: z.string().uuid().nullable().default(null),
  fileName: z.string().max(300),
  /** Exact text of the source clause. */
  quote: z.string().max(3000),
});
export type RuleSourceCitation = z.infer<typeof RuleSourceCitationSchema>;

export const PlaybookRuleP7InputSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(200),
  standardPosition: z.string().trim().min(1).max(4000),
  /** Ordered: most preferred first. */
  fallbacks: z.array(RuleFallbackSchema).max(10).default([]),
  unacceptable: z.array(RuleUnacceptableSchema).max(15).default([]),
  guidance: z.string().max(4000).default(''),
  severity: z.enum(PLAYBOOK_SEVERITIES).default('medium'),
  /** True when a contract may simply omit this clause. */
  absenceAcceptable: z.boolean().default(false),
  sources: z.array(RuleSourceCitationSchema).max(10).default([]),
});
export type PlaybookRuleP7Input = z.infer<typeof PlaybookRuleP7InputSchema>;

export const PutPlaybookRulesP7Schema = z.object({ rules: z.array(PlaybookRuleP7InputSchema).max(60) });

export interface PlaybookRuleP7DTO extends PlaybookRuleDTO {
  fallbacks: RuleFallback[];
  unacceptable: RuleUnacceptable[];
  absenceAcceptable: boolean;
  sources: RuleSourceCitation[];
}

export interface PlaybookDetailP7DTO extends PlaybookDTO {
  rules: PlaybookRuleP7DTO[];
  /** The caller's role: owner, editor, viewer, 'admin' (workspace admin without a role) or null (published, no role). */
  myRole: PlaybookRole | 'admin' | null;
}

export interface RuleStructure { fallbacks: RuleFallback[]; unacceptable: RuleUnacceptable[]; absenceAcceptable: boolean }

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The structured view of a stored rule. The legacy lists (fallback_positions, red_flags) stay the source
 * of truth for the texts and their order (older writers such as precedent recommendations only update
 * those); the structured columns contribute the notes / reasons, matched by text.
 */
export function ruleStructure(r: {
  fallbackPositions?: string[] | null; redFlags?: string[] | null;
  fallbacks?: Partial<RuleFallback>[] | null; unacceptable?: Partial<RuleUnacceptable>[] | null; absenceAcceptable?: boolean | null;
}): RuleStructure {
  const notes = new Map((r.fallbacks ?? []).filter((f) => f?.position).map((f) => [norm(String(f.position)), String(f.note ?? '')]));
  const reasons = new Map((r.unacceptable ?? []).filter((u) => u?.deviation).map((u) => [norm(String(u.deviation)), String(u.reason ?? '')]));
  return {
    fallbacks: (r.fallbackPositions ?? []).map((position) => ({ position, note: notes.get(norm(position)) ?? '' })),
    unacceptable: (r.redFlags ?? []).map((deviation) => ({ deviation, reason: reasons.get(norm(deviation)) ?? '' })),
    absenceAcceptable: r.absenceAcceptable === true,
  };
}

/** Column values for a rule written through the P7 API: legacy lists kept in sync with the structured ones. */
export function ruleColumns(r: PlaybookRuleP7Input): {
  title: string; standardPosition: string; fallbackPositions: string[]; redFlags: string[]; guidance: string; severity: PlaybookSeverity;
  fallbacks: RuleFallback[]; unacceptable: RuleUnacceptable[]; absenceAcceptable: boolean; metadata: Record<string, unknown>;
} {
  return {
    title: r.title, standardPosition: r.standardPosition,
    fallbackPositions: r.fallbacks.map((f) => f.position), redFlags: r.unacceptable.map((u) => u.deviation),
    guidance: r.guidance, severity: r.severity,
    fallbacks: r.fallbacks, unacceptable: r.unacceptable, absenceAcceptable: r.absenceAcceptable,
    metadata: r.sources.length ? { sources: r.sources } : {},
  };
}

/** A rule as the review engine sees it (legacy fields plus the structure). */
export interface ReviewRule {
  title: string;
  standardPosition: string;
  fallbackPositions: string[];
  redFlags: string[];
  guidance: string;
  severity: PlaybookSeverity;
  fallbacks: RuleFallback[];
  unacceptable: RuleUnacceptable[];
  absenceAcceptable: boolean;
}

// ───────────────────────── D3: review modes and follow-ups ─────────────────────────

/** Where the clause landed on the rule's ladder of positions. */
export const MATCHED_POSITION_KINDS = ['standard', 'fallback', 'unacceptable', 'outside', 'absent_ok', 'missing'] as const;
export type MatchedPositionKind = (typeof MATCHED_POSITION_KINDS)[number];
export interface MatchedPosition { kind: MatchedPositionKind; fallbackIndex: number | null }

/** The position a rule is re-run against (follow-up). */
export const RULE_TARGETS = ['standard', 'fallback', 'custom'] as const;
export type RuleTargetKind = (typeof RULE_TARGETS)[number];
export interface RuleTarget { kind: RuleTargetKind; fallbackIndex: number | null; text: string }

export const StartReviewP7Schema = z.object({
  mode: z.enum(REVIEW_MODES).default('full'),
  params: ReviewParamsSchema.optional(),
  /** Switch playbook before running. */
  playbookId: z.string().uuid().optional(),
});
export type StartReviewP7Input = z.infer<typeof StartReviewP7Schema>;

export const PutReviewParamsSchema = z.object({ mode: z.enum(REVIEW_MODES).optional(), params: ReviewParamsSchema });

export const FindingFollowUpSchema = z.object({
  target: z.enum(RULE_TARGETS),
  fallbackIndex: z.number().int().min(0).max(9).optional(),
  customPosition: z.string().trim().max(4000).optional(),
  /** Extra instruction for this rule, e.g. "keep the cap at 12 months, drop the floor". */
  instruction: z.string().trim().max(2000).optional(),
}).refine((b) => b.target !== 'custom' || !!b.customPosition, { message: 'Write the position to re-run against', path: ['customPosition'] })
  .refine((b) => b.target !== 'fallback' || b.fallbackIndex !== undefined, { message: 'Choose a fallback', path: ['fallbackIndex'] });
export type FindingFollowUpInput = z.infer<typeof FindingFollowUpSchema>;

export const AcceptAndRerunSchema = z.object({
  /** Findings whose suggested redline is accepted as is. */
  acceptFindingIds: z.array(z.string().uuid()).max(200).default([]),
  /**
   * Findings to re-run (in the light of the accepted changes). Omitted: every other reviewed finding of the
   * current version that is not accepted, not rejected and not aligned.
   */
  rerunFindingIds: z.array(z.string().uuid()).max(200).optional(),
});
export type AcceptAndRerunInput = z.infer<typeof AcceptAndRerunSchema>;

/** Per-finding review detail (contract_findings.metadata.p7 plus the follow-up target). */
export interface FindingP7Detail {
  findingId: string;
  matched: MatchedPosition | null;
  /** Set when a follow-up re-ran the rule against another position. */
  target: RuleTarget | null;
  instruction: string | null;
  mode: ReviewMode | null;
  /** Number of agreed (accepted) changes the rule was assessed against. */
  agreedChanges: number;
}

export interface ContractReviewP7DTO {
  contractId: string;
  mode: ReviewMode;
  params: ReviewParams;
  /** False until the parameters have been saved once. */
  configured: boolean;
  precedentFiles: { id: string; name: string }[];
  /** By finding id. */
  findings: Record<string, FindingP7Detail>;
  /** By rule id: the rule's ladder of positions (for the follow-up picker). */
  rules: Record<string, { title: string; standardPosition: string; fallbacks: RuleFallback[]; unacceptable: RuleUnacceptable[]; absenceAcceptable: boolean }>;
}

/** Extra field on `contract.finding` stream events emitted by the Phase 7 review. */
export interface ContractFindingP7Extra { p7?: FindingP7Detail }

export function readFindingP7(findingId: string, metadata: Record<string, unknown> | null | undefined): FindingP7Detail {
  const m = (metadata ?? {}) as Record<string, unknown>;
  const p7 = (m.p7 ?? {}) as Record<string, unknown>;
  const o = (m.p7Override ?? null) as Record<string, unknown> | null;
  const matched = p7.matched && typeof p7.matched === 'object' ? p7.matched as Record<string, unknown> : null;
  return {
    findingId,
    matched: matched && (MATCHED_POSITION_KINDS as readonly string[]).includes(String(matched.kind))
      ? { kind: matched.kind as MatchedPositionKind, fallbackIndex: typeof matched.fallbackIndex === 'number' ? matched.fallbackIndex : null }
      : null,
    target: o && (RULE_TARGETS as readonly string[]).includes(String(o.kind))
      ? { kind: o.kind as RuleTargetKind, fallbackIndex: typeof o.fallbackIndex === 'number' ? o.fallbackIndex : null, text: String(o.text ?? '') }
      : null,
    instruction: o && typeof o.instruction === 'string' && o.instruction ? o.instruction : null,
    mode: p7.mode === 'full' || p7.mode === 'redline_only' ? p7.mode : null,
    agreedChanges: typeof p7.agreedChanges === 'number' ? p7.agreedChanges : 0,
  };
}

/** Human label for a matched position (memo, UI). */
export function matchedPositionLabel(m: MatchedPosition | null | undefined): string {
  if (!m) return 'Not classified';
  switch (m.kind) {
    case 'standard': return 'Meets the standard position';
    case 'fallback': return `Meets fallback ${(m.fallbackIndex ?? 0) + 1}`;
    case 'unacceptable': return 'Unacceptable deviation';
    case 'outside': return 'Outside every acceptable position';
    case 'absent_ok': return 'Absent (acceptable)';
    case 'missing': return 'Missing';
  }
}

// ───────────────────────── D6: playbook roles ─────────────────────────

export const PLAYBOOK_ROLES = ['owner', 'editor', 'viewer'] as const;
export type PlaybookRole = (typeof PLAYBOOK_ROLES)[number];

export const SetPlaybookMemberSchema = z.object({
  userId: z.string().uuid().optional(),
  email: z.string().trim().email().optional(),
  /** owner transfers ownership (the previous owner becomes an editor). */
  role: z.enum(PLAYBOOK_ROLES),
}).refine((b) => !!b.userId || !!b.email, { message: 'Give the userId or email of a workspace member' });
export type SetPlaybookMemberInput = z.infer<typeof SetPlaybookMemberSchema>;

export interface PlaybookMemberDTO { userId: string; name: string; email: string; role: PlaybookRole; addedAt: string | null }

export interface PlaybookAdminRowDTO extends PlaybookDTO {
  ownerName: string;
  ownerEmail: string;
  editors: { userId: string; name: string }[];
  viewers: { userId: string; name: string }[];
  /** Contracts that use this playbook. */
  contractCount: number;
  createdAt: string;
}

export interface PlaybookAdminDTO {
  playbooks: PlaybookAdminRowDTO[];
  owners: { id: string; name: string }[];
  contractTypes: string[];
}

export const PlaybookAdminQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  ownerId: z.string().uuid().optional(),
  contractType: z.string().trim().max(120).optional(),
  status: z.enum(['published', 'draft']).optional(),
  /** Playbooks where this user has any role. */
  memberId: z.string().uuid().optional(),
});

// ───────────────────────── D5: playbook builder ─────────────────────────

export const BUILDER_MAX_SOURCES = 5;
export const BUILDER_SOURCE_MAX_CHARS = 150_000;

export const BuilderRuleSchema = PlaybookRuleP7InputSchema.omit({ id: true }).extend({ key: z.string().trim().min(1).max(40) });
export type BuilderRule = z.infer<typeof BuilderRuleSchema>;

export const CreateBuilderSessionSchema = z.object({
  name: z.string().trim().max(200).optional(),
  contractType: z.string().trim().max(120).optional(),
  partySide: z.string().trim().max(120).optional(),
});

export const BuilderAddSourcesSchema = z.object({ fileIds: z.array(z.string().uuid()).min(1).max(BUILDER_MAX_SOURCES) });
export const BuilderMessageSchema = z.object({ content: z.string().trim().min(1).max(8000) });
export const BuilderDraftSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  contractType: z.string().trim().max(120).optional(),
  partySide: z.string().trim().max(120).optional(),
  rules: z.array(BuilderRuleSchema).max(60).optional(),
});
export const BuilderTestSchema = z.object({ fileId: z.string().uuid() });
export const BuilderSaveSchema = z.object({ name: z.string().trim().min(1).max(200).optional(), published: z.boolean().default(false) });

export interface BuilderSourceDTO { id: string; fileId: string | null; fileName: string; chars: number; addedAt: string }

export interface BuilderMessageDTO {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** What the assistant changed in the draft (titles), for the change chips. */
  changes: string[];
  createdAt: string;
}

export interface BuilderTestResultDTO {
  ruleKey: string;
  ruleTitle: string;
  label: ContractFindingLabel | null;
  matched: MatchedPosition | null;
  clauseText: string | null;
  explanation: string;
  suggestedRedline: string | null;
  error: string | null;
}

export interface BuilderTestDTO { fileName: string; ranAt: string; results: BuilderTestResultDTO[] }

export interface BuilderSessionDTO {
  id: string;
  name: string;
  contractType: string;
  partySide: string;
  status: 'drafting' | 'saved';
  playbookId: string | null;
  sources: BuilderSourceDTO[];
  messages: BuilderMessageDTO[];
  draft: BuilderRule[];
  test: BuilderTestDTO | null;
  createdAt: string;
  updatedAt: string;
}

export interface BuilderSessionSummaryDTO {
  id: string; name: string; status: 'drafting' | 'saved'; playbookId: string | null; ruleCount: number; sourceCount: number; updatedAt: string;
}

// ───────────────────────── D7: Word add-in ─────────────────────────

export const ADDIN_MAX_ALTERNATIVES = 3;

export const AddinAlternativesSchema = z.object({
  text: z.string().min(1, 'The document is empty').max(ADDIN_MAX_TEXT_CHARS, 'The document is too long for one request; select a part of it'),
  scope: z.enum(ADDIN_EDIT_SCOPES).default('document'),
  instruction: z.string().trim().min(1, 'Say what to change').max(4000),
  playbookId: z.string().uuid().nullish(),
  /** Options per edit (2 or 3). */
  count: z.number().int().min(2).max(ADDIN_MAX_ALTERNATIVES).default(3),
});
export type AddinAlternativesInput = z.infer<typeof AddinAlternativesSchema>;

export interface AddinAlternativeDTO {
  /** Short name of the option, e.g. "Firm", "Balanced", "Concise". */
  label: string;
  replacement: string;
  rationale: string;
}

export interface AddinAlternativeSuggestionDTO {
  id: string;
  /** Exact substring of the submitted text. */
  original: string;
  occurrence: number;
  start: number;
  alternatives: AddinAlternativeDTO[];
}

export interface AddinAlternativesDTO { suggestions: AddinAlternativeSuggestionDTO[]; dropped: number }

export interface AddinWordAgentDTO {
  id: string;
  name: string;
  handle: string;
  description: string;
  version: number;
  inputs: CustomAgentInputField[];
}

export const AddinWordAgentRunSchema = z.object({
  text: z.string().min(1, 'The document is empty').max(ADDIN_MAX_TEXT_CHARS, 'The document is too long for one request; select a part of it'),
  scope: z.enum(ADDIN_EDIT_SCOPES).default('document'),
  task: z.string().trim().max(4000).default(''),
  inputs: z.record(z.string(), z.union([z.string().max(5000), z.boolean()])).default({}),
});
export type AddinWordAgentRunInput = z.infer<typeof AddinWordAgentRunSchema>;

export interface AddinWordAgentRunDTO {
  agentId: string;
  agentName: string;
  version: number;
  /** Markdown; [[p:n]] markers point at `passages` (text of the open document). */
  markdown: string;
  passages: { index: number; text: string }[];
}

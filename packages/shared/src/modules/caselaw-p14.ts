// Phase 14 — P3: case-law source setup per workspace, proposition checks in cite checks, review-grid risk flags.
import { z } from 'zod';

// ───────────────────────── Case-law source setup (Settings → Integrations) ─────────────────────────

/** Where the case-law connection of a workspace comes from: its own token, the server's default, or none. */
export type CaseLawOrigin = 'workspace' | 'instance' | 'none';
export type CaseLawTestStatus = 'untested' | 'ok' | 'failed';
export type CaseLawTestCode = 'ok' | 'unauthorized' | 'unreachable' | 'rate_limited' | 'not_configured' | 'error';

export interface CaseLawConnectionDTO {
  sourceId: 'courtlistener';
  /** Case law can be searched and citations resolved (workspace token, or the server's default). */
  configured: boolean;
  origin: CaseLawOrigin;
  /** Last four characters of the workspace token ("…a1b2"); never the token itself. */
  hint: string | null;
  status: CaseLawTestStatus;
  lastTestedAt: string | null;
  lastTestMessage: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
}

export interface CaseLawTestResultDTO { ok: boolean; code: CaseLawTestCode; message: string; testedAt: string }

export const SetCaseLawTokenSchema = z.object({ token: z.string().trim().min(8).max(200).regex(/^[A-Za-z0-9._-]+$/, 'Letters, digits, dots, dashes and underscores only') });
export type SetCaseLawTokenInput = z.infer<typeof SetCaseLawTokenSchema>;
/** Test a token before saving it (`token`), or the stored connection (no body). */
export const TestCaseLawTokenSchema = z.object({ token: z.string().trim().min(8).max(200).optional() });

// ───────────────────────── Citation coverage and proposition checks ─────────────────────────

export const CITE_JURISDICTIONS = ['US', 'UK', 'EU'] as const;
export type CiteJurisdiction = (typeof CITE_JURISDICTIONS)[number];

export const PROPOSITION_SUPPORTS = ['supported', 'partial', 'not_supported', 'unverified'] as const;
export type PropositionSupport = (typeof PROPOSITION_SUPPORTS)[number];

/** Where the source text of a proposition check came from. */
export type PropositionSourceKind = 'courtlistener' | 'eurlex' | 'find_case_law' | 'workspace';

export interface CitePropositionCheck {
  /** The sentence or clause the document attributes to the authority. */
  proposition: string;
  support: PropositionSupport;
  /** One sentence: why. */
  reason: string;
  /** Exact text of the source that supports (or contradicts) the proposition. Null when there was no source text. */
  passage: string | null;
  source: { kind: PropositionSourceKind; title: string; url: string | null; fileId?: string | null } | null;
  /** AI-assessed (false for the deterministic fallback). */
  ai: boolean;
}

export interface CiteCheckSummary {
  found: number;
  /** Resolved to a case and its treatment checked. */
  treatmentChecked: number;
  /** Proposition compared with the source text. */
  propositionChecked: number;
  /** Neither treatment nor proposition could be checked. */
  couldNotCheck: number;
  byJurisdiction: Record<CiteJurisdiction, number>;
  propositions: Record<PropositionSupport, number>;
}

// ───────────────────────── Review-grid risk flags ─────────────────────────

export const GRID_RISK_RULE_KINDS = [
  'equals', 'not_equals', 'contains', 'not_contains', 'missing', 'present', 'number_gt', 'number_lt', 'date_before', 'date_after', 'ai',
] as const;
export type GridRiskRuleKind = (typeof GRID_RISK_RULE_KINDS)[number];

export const GRID_RISK_LEVELS = ['red', 'amber', 'green'] as const;
export type GridRiskLevel = (typeof GRID_RISK_LEVELS)[number];

export interface GridRiskRule {
  kind: GridRiskRuleKind;
  /** equals / not_equals / contains / not_contains: the text ("No", "uncapped"); several values separated by "|". */
  value?: string;
  /** number_gt / number_lt: the threshold (currency symbols and k/m/bn suffixes in answers are understood). */
  threshold?: number;
  /** date_before / date_after: YYYY-MM-DD. */
  date?: string;
  /** Level for a matching cell (AI rules choose per cell). */
  level: 'red' | 'amber';
  /** ai: what makes an answer risky ("Assignment allowed without consent"). */
  instruction?: string;
}

export const GridRiskRuleSchema = z.object({
  kind: z.enum(GRID_RISK_RULE_KINDS),
  value: z.string().trim().max(200).optional(),
  threshold: z.number().finite().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  level: z.enum(['red', 'amber']).default('red'),
  instruction: z.string().trim().max(600).optional(),
}).superRefine((r, ctx) => {
  const need = (ok: boolean, path: string, message: string) => { if (!ok) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message }); };
  if (['equals', 'not_equals', 'contains', 'not_contains'].includes(r.kind)) need(!!r.value, 'value', 'Give the text to compare with');
  if (r.kind === 'number_gt' || r.kind === 'number_lt') need(r.threshold != null, 'threshold', 'Give a number');
  if (r.kind === 'date_before' || r.kind === 'date_after') need(!!r.date, 'date', 'Give a date');
  if (r.kind === 'ai') need(!!r.instruction && r.instruction.length >= 5, 'instruction', 'Describe what makes an answer risky');
});
export const SetGridRiskRuleSchema = z.object({ rule: GridRiskRuleSchema.nullable() });

export interface GridCellRiskDTO {
  cellId: string;
  rowId: string;
  columnId: string;
  level: GridRiskLevel;
  reason: string;
  source: 'rule' | 'ai';
}

export interface GridRowRiskDTO { rowId: string; level: GridRiskLevel | null; red: number; amber: number; green: number }

export interface GridRiskDTO {
  rules: { columnId: string; rule: GridRiskRule }[];
  cells: GridCellRiskDTO[];
  rows: GridRowRiskDTO[];
  totals: { red: number; amber: number; green: number; riskyRows: number };
  /** Cells of AI-assessed columns still waiting for an assessment. */
  aiPending: number;
}

// Phase 2 — owned by the Contracts agent. Zod request schemas + response DTOs for playbooks,
// contracts, findings, versions, negotiation history and obligations.
import { z } from 'zod';
import type { Citation } from '../citations.js';

// ───────────────────────── Enums ─────────────────────────

export const CONTRACT_FINDING_LABELS = ['aligned', 'needs_review', 'deviates', 'not_found'] as const;
export type ContractFindingLabel = (typeof CONTRACT_FINDING_LABELS)[number];

export const CONTRACT_FINDING_STATUSES = ['pending', 'running', 'done', 'error', 'accepted', 'rejected'] as const;
export type ContractFindingStatus = (typeof CONTRACT_FINDING_STATUSES)[number];

export const CONTRACT_STATUSES = ['intake', 'reviewing', 'reviewed', 'negotiating', 'signed', 'failed'] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const PLAYBOOK_SEVERITIES = ['low', 'medium', 'high'] as const;
export type PlaybookSeverity = (typeof PLAYBOOK_SEVERITIES)[number];

export const CONTRACT_RISK_LEVELS = ['low', 'medium', 'high'] as const;
export type ContractRiskLevel = (typeof CONTRACT_RISK_LEVELS)[number];

export const OBLIGATION_CATEGORIES = [
  'payment', 'delivery', 'confidentiality', 'reporting', 'compliance', 'insurance', 'termination', 'notice', 'other',
] as const;
export type ObligationCategory = (typeof OBLIGATION_CATEGORIES)[number];

export const OBLIGATION_STATUSES = ['open', 'done', 'waived'] as const;
export type ObligationStatus = (typeof OBLIGATION_STATUSES)[number];

/** Change of a rule's label between two versions (negotiation history). */
export const CONTRACT_TRENDS = ['improved', 'worsened', 'unchanged', 'new'] as const;
export type ContractTrend = (typeof CONTRACT_TRENDS)[number];

// ───────────────────────── Playbooks ─────────────────────────

export const PlaybookRuleInputSchema = z.object({
  /** Existing rule id (kept when rules are re-saved so findings stay linked). */
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(200),
  standardPosition: z.string().trim().min(1).max(4000),
  fallbackPositions: z.array(z.string().trim().min(1).max(2000)).max(10).default([]),
  redFlags: z.array(z.string().trim().min(1).max(1000)).max(15).default([]),
  guidance: z.string().max(4000).default(''),
  severity: z.enum(PLAYBOOK_SEVERITIES).default('medium'),
});
export type PlaybookRuleInput = z.infer<typeof PlaybookRuleInputSchema>;

export const CreatePlaybookSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).default(''),
  contractType: z.string().trim().max(120).default('General'),
  partySide: z.string().trim().max(120).default(''),
  published: z.boolean().default(false),
  rules: z.array(PlaybookRuleInputSchema).max(60).default([]),
});
export type CreatePlaybookInput = z.infer<typeof CreatePlaybookSchema>;

export const UpdatePlaybookSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
  contractType: z.string().trim().max(120).optional(),
  partySide: z.string().trim().max(120).optional(),
  published: z.boolean().optional(),
});

export const PutPlaybookRulesSchema = z.object({ rules: z.array(PlaybookRuleInputSchema).max(60) });

/** POST /playbooks/generate as JSON (multipart uploads use field `file` + the same optional fields). */
export const GeneratePlaybookSchema = z.object({
  fileId: z.string().uuid(),
  name: z.string().trim().max(200).optional(),
  partySide: z.string().trim().max(120).optional(),
});

/** POST /playbooks/seed: which templates to create (default: all that do not exist yet). */
export const SeedPlaybooksSchema = z.object({ templates: z.array(z.string().max(200)).max(10).optional() });

// ───────────────────────── Contracts ─────────────────────────

export const UpdateContractSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  counterparty: z.string().trim().max(300).optional(),
  contractType: z.string().trim().max(120).optional(),
  playbookId: z.string().uuid().nullable().optional(),
  projectId: z.string().uuid().nullable().optional(),
  matterId: z.string().uuid().nullable().optional(),
  status: z.enum(CONTRACT_STATUSES).optional(),
});

export const RunContractReviewSchema = z.object({
  findingIds: z.array(z.string().uuid()).max(200).optional(),
  /** Switch playbook before running (full review only). */
  playbookId: z.string().uuid().optional(),
});

export const UpdateContractFindingSchema = z.object({
  /** accepted = apply the (possibly edited) redline in the export; rejected = keep the original; done = undo a decision. */
  status: z.enum(['accepted', 'rejected', 'done']),
  suggestedRedline: z.string().max(20_000).optional(),
});

export const UpdateObligationSchema = z.object({ status: z.enum(OBLIGATION_STATUSES) });

// ───────────────────────── DTOs ─────────────────────────

export interface PlaybookRuleDTO {
  id: string;
  ordinal: number;
  title: string;
  standardPosition: string;
  fallbackPositions: string[];
  redFlags: string[];
  guidance: string;
  severity: PlaybookSeverity;
}

export interface PlaybookDTO {
  id: string;
  name: string;
  description: string;
  contractType: string;
  partySide: string;
  published: boolean;
  ownerId: string;
  ruleCount: number;
  /** Template name when the playbook was seeded from a built-in template. */
  template: string | null;
  canEdit: boolean;
  updatedAt: string;
}

export interface PlaybookDetailDTO extends PlaybookDTO {
  rules: PlaybookRuleDTO[];
}

/** A built-in template that can be created with POST /playbooks/seed. */
export interface PlaybookTemplateDTO {
  name: string;
  description: string;
  contractType: string;
  partySide: string;
  ruleCount: number;
  exists: boolean;
}

export type ContractLabelCounts = Record<ContractFindingLabel, number>;

export interface ContractSummaryDTO {
  id: string;
  title: string;
  counterparty: string;
  contractType: string;
  status: ContractStatus;
  playbookId: string | null;
  playbookName: string | null;
  projectId: string | null;
  matterId: string | null;
  fileId: string;
  fileName: string;
  fileStatus: string;
  ownerId: string;
  ownerName: string | null;
  versionNumber: number;
  riskLevel: ContractRiskLevel | null;
  labelCounts: ContractLabelCounts;
  /** Findings still pending/running in the current version. */
  pendingCount: number;
  permission: 'owner' | 'admin' | 'edit' | 'view';
  createdAt: string;
  updatedAt: string;
}

export interface ContractFindingDTO {
  id: string;
  versionId: string | null;
  ruleId: string | null;
  ruleTitle: string;
  ordinal: number;
  severity: PlaybookSeverity;
  label: ContractFindingLabel | null;
  status: ContractFindingStatus;
  /** Exact clause text from the document (null when the topic is not covered). */
  clauseText: string | null;
  /** True when clauseText was located verbatim in the document text (the redline can be applied). */
  clauseExact: boolean;
  explanation: string | null;
  suggestedRedline: string | null;
  /** The model's original suggestion when the reviewer edited the redline. */
  originalRedline: string | null;
  citations: Citation[];
  error: string | null;
  editedBy: string | null;
  updatedAt: string;
  /** Phase 14 — P1: the finding's stance towards the party we act for ('unknown' = neutral review); absent on older findings. */
  stance?: import('./party-p14.js').FindingStance | null;
  /** Phase 14 — P1: the party the finding was assessed for (null = neutral). */
  actingFor?: string | null;
}

export interface ContractVersionDTO {
  id: string;
  versionNumber: number;
  fileId: string;
  fileName: string;
  fileStatus: string;
  note: string;
  createdBy: string;
  createdAt: string;
}

export interface ContractDetailDTO extends ContractSummaryDTO {
  summary: string | null;
  summaryCitations: Citation[];
  error: string | null;
  currentVersionId: string | null;
  versions: ContractVersionDTO[];
  findings: ContractFindingDTO[];
  /** Detected at intake: suggested playbook etc. */
  intake: { suggestedPlaybookId: string | null; detectedBy: 'model' | 'mock' | 'filename' | null };
}

export interface ContractHistoryCell {
  versionNumber: number;
  findingId: string | null;
  label: ContractFindingLabel | null;
  status: ContractFindingStatus | null;
}

export interface ContractHistoryRow {
  ruleKey: string;
  ruleTitle: string;
  cells: ContractHistoryCell[];
  /** Latest version vs the one before it. */
  trend: ContractTrend;
}

export interface ContractHistoryDTO {
  versions: ContractVersionDTO[];
  rows: ContractHistoryRow[];
}

export interface ObligationDTO {
  id: string;
  contractId: string;
  contractTitle: string;
  party: string;
  description: string;
  category: string;
  dueDate: string | null;
  timing: string;
  status: ObligationStatus;
  citations: Citation[];
  createdAt: string;
}

/** Events on channel.contract(id) / GET /contracts/:id/stream. */
export type ContractStreamEvent =
  | { type: 'contract.finding'; contractId: string; finding: ContractFindingDTO }
  | { type: 'contract.status'; contractId: string; status: ContractStatus; error?: string | null }
  | { type: 'contract.summary'; contractId: string }
  | { type: 'contract.obligations'; contractId: string; count: number };

// ───────────────────────── Negotiation history (pure) ─────────────────────────

/** Higher is better for us. A missing clause ranks above an outright deviation. */
const CONTRACT_LABEL_SCORE: Record<ContractFindingLabel, number> = { aligned: 3, needs_review: 2, not_found: 1, deviates: 0 };

export function contractTrend(prev: ContractFindingLabel | null | undefined, next: ContractFindingLabel | null | undefined): ContractTrend {
  if (!prev && next) return 'new';
  if (!prev || !next || prev === next) return 'unchanged';
  return CONTRACT_LABEL_SCORE[next] > CONTRACT_LABEL_SCORE[prev] ? 'improved'
    : CONTRACT_LABEL_SCORE[next] < CONTRACT_LABEL_SCORE[prev] ? 'worsened' : 'unchanged';
}

/** Per rule, the label in each version, and the trend between the last two versions that have a label. */
export function computeContractHistory(
  versions: ContractVersionDTO[],
  findings: Array<Pick<ContractFindingDTO, 'id' | 'versionId' | 'ruleId' | 'ruleTitle' | 'label' | 'status' | 'ordinal'>>,
): ContractHistoryDTO {
  const ordered = [...versions].sort((a, b) => a.versionNumber - b.versionNumber);
  const byId = new Map(ordered.map((v) => [v.id, v.versionNumber]));
  const rows = new Map<string, { ruleTitle: string; ordinal: number; byVersion: Map<number, (typeof findings)[number]> }>();
  for (const f of findings) {
    const vn = f.versionId ? byId.get(f.versionId) : undefined;
    if (vn === undefined) continue;
    const key = f.ruleId ?? `title:${f.ruleTitle.toLowerCase()}`;
    const row = rows.get(key) ?? { ruleTitle: f.ruleTitle, ordinal: f.ordinal, byVersion: new Map() };
    row.byVersion.set(vn, f);
    if (vn === ordered[ordered.length - 1]?.versionNumber) { row.ruleTitle = f.ruleTitle; row.ordinal = f.ordinal; }
    rows.set(key, row);
  }
  const out: ContractHistoryRow[] = [...rows.entries()].map(([ruleKey, r]) => {
    const cells = ordered.map((v) => {
      const f = r.byVersion.get(v.versionNumber);
      return { versionNumber: v.versionNumber, findingId: f?.id ?? null, label: f?.label ?? null, status: f?.status ?? null };
    });
    const last = cells[cells.length - 1];
    const prev = cells.length > 1 ? cells[cells.length - 2] : undefined;
    const trend: ContractTrend = cells.length < 2 || !last?.label ? 'unchanged' : contractTrend(prev?.label ?? null, last.label);
    return { ruleKey, ruleTitle: r.ruleTitle, cells, trend, _ord: r.ordinal };
  }).sort((a, b) => a._ord - b._ord).map(({ _ord, ...row }) => { void _ord; return row; });
  return { versions: ordered, rows: out };
}

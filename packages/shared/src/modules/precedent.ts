// Phase 4 — Precedent bank (agent C): topics tracked across executed deals, benchmarks shown per finding,
// playbook recommendations and the contracts portfolio. Owned by the precedent agent (see docs/05-phase4-contracts.md).
import { z } from 'zod';
import type { Citation } from '../citations.js';
import type { ContractFindingLabel, ContractRiskLevel, ContractStatus, ObligationStatus, PlaybookSeverity } from './contracts.js';

// ───────────────────────── Enums ─────────────────────────

/** Terms that can be compared across executed deals (normalised from the signed clause text). */
export const PRECEDENT_TOPICS = [
  'liability_cap', 'governing_law', 'payment_days', 'confidentiality_years', 'notice_days', 'auto_renewal',
] as const;
export type PrecedentTopic = (typeof PRECEDENT_TOPICS)[number];

export const PRECEDENT_TOPIC_LABELS: Record<PrecedentTopic, string> = {
  liability_cap: 'Liability cap',
  governing_law: 'Governing law',
  payment_days: 'Payment terms',
  confidentiality_years: 'Confidentiality term',
  notice_days: 'Termination notice',
  auto_renewal: 'Auto-renewal',
};

/** precedent: executed deals accepted this position and it meets the standard; push_back: deals accepted it but the playbook flags it; escalate: no deal has it and it deviates; no_data: not enough precedent. */
export const BENCHMARK_VERDICTS = ['precedent', 'push_back', 'escalate', 'no_data'] as const;
export type BenchmarkVerdict = (typeof BENCHMARK_VERDICTS)[number];

export const RECOMMENDATION_KINDS = ['relax_standard', 'add_fallback', 'tighten'] as const;
export type RecommendationKind = (typeof RECOMMENDATION_KINDS)[number];

export const RECOMMENDATION_STATUSES = ['open', 'accepted', 'dismissed'] as const;
export type RecommendationStatus = (typeof RECOMMENDATION_STATUSES)[number];

/** Minimum executed deals (distinct contracts) in the window before a playbook change is proposed. */
export const RECOMMENDATION_MIN_DEALS = 3;
export const RECOMMENDATION_WINDOW_DAYS = 365;

export const AI_ASSESSED_NOTE = 'AI-assessed. Positions are read from the signed clauses of executed deals and matched by value. Check the deals listed before relying on a benchmark or recommendation.';

// ───────────────────────── Requests ─────────────────────────

/** POST /contracts/:id/executed: marks the contract signed and starts extracting its positions. */
export const MarkExecutedSchema = z.object({
  /** ISO date or datetime of execution; defaults to now. */
  executedAt: z.string().max(40).optional(),
});

// ───────────────────────── Benchmarks ─────────────────────────

export interface PrecedentExampleDTO {
  contractId: string;
  contractTitle: string;
  counterparty: string;
  executedAt: string;
  valueLabel: string | null;
  /** The signed clause, as it reads in that deal. */
  clauseExcerpt: string;
  /** Same value as the finding under review. */
  matches: boolean;
  citations: Citation[];
}

export interface BenchmarkDistributionBin {
  valueKey: string;
  valueLabel: string;
  /** Distinct executed deals with this value. */
  count: number;
  /** This finding's value. */
  current: boolean;
}

export interface BenchmarkDTO {
  findingId: string;
  ruleTitle: string;
  topic: PrecedentTopic | null;
  topicLabel: string | null;
  verdict: BenchmarkVerdict;
  verdictLabel: string;
  /** The value read from this finding's clause, when one can be read. */
  currentValueLabel: string | null;
  /** Counts over the executed deals the caller can access (this contract excluded). */
  deals: {
    total: number;
    matching: number;
    totalLast12Months: number;
    matchingLast12Months: number;
    /** Most recent executed deal date, for recency. */
    latestExecutedAt: string | null;
  };
  /** Latest executed deals with this topic (up to 5), most recent first. */
  examples: PrecedentExampleDTO[];
  distribution: BenchmarkDistributionBin[];
  /** Always true: the verdict is an AI-assessed reading, not authoritative. */
  aiAssessed: true;
  note: string;
}

export interface ContractBenchmarksDTO {
  contractId: string;
  benchmarks: BenchmarkDTO[];
  note: string;
}

// ───────────────────────── Playbook recommendations ─────────────────────────

export interface RecommendationEvidenceExample {
  contractId: string;
  contractTitle: string;
  executedAt: string;
  valueLabel: string | null;
}

export interface PlaybookRecommendationDTO {
  id: string;
  playbookId: string;
  playbookName: string;
  ruleId: string | null;
  ruleTitle: string;
  /** The rule's current standard position, for comparison with the proposal. */
  currentStandard: string;
  kind: RecommendationKind;
  title: string;
  rationale: string;
  /** Proposed new text: replaces the standard (relax_standard, tighten) or is added as a fallback (add_fallback). */
  proposal: string;
  evidence: {
    /** Executed deals behind it, in the window. */
    count: number;
    /** Examples the caller can access. */
    examples: RecommendationEvidenceExample[];
  };
  status: RecommendationStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  /** Edit rights on the playbook (accept / dismiss). */
  canDecide: boolean;
  note: string;
}

// ───────────────────────── Portfolio ─────────────────────────

export interface PortfolioSeverityRow {
  severity: PlaybookSeverity;
  deviates: number;
  needs_review: number;
  not_found: number;
  aligned: number;
}

export interface PortfolioCounterpartyRow {
  counterparty: string;
  contracts: number;
  deviates: number;
  needsReview: number;
  highestRisk: ContractRiskLevel | null;
  latestUpdate: string;
}

export interface PortfolioNegotiatedRow {
  ruleTitle: string;
  contracts: number;
  redlinesAccepted: number;
  redlinesRejected: number;
  redlinesEdited: number;
  /** Times a rule's label changed from one version to the next, across contracts. */
  labelChanges: number;
}

export interface PortfolioVolumeRow {
  /** YYYY-MM */
  month: string;
  created: number;
  reviewed: number;
  signed: number;
}

export interface PortfolioTurnaround {
  /** Median days from upload to a completed review. */
  createdToReviewedDays: number | null;
  /** Median days from upload to signature. */
  createdToSignedDays: number | null;
  reviewedCount: number;
  signedCount: number;
}

export interface PortfolioDriftSeries {
  topic: PrecedentTopic;
  label: string;
  /** Unit of the value: months, days, years, or % of deals (auto-renewal). */
  unit: string;
  series: Array<{ period: string; value: number; deals: number }>;
}

export interface PortfolioRenewalRow {
  obligationId: string;
  contractId: string;
  contractTitle: string;
  party: string;
  description: string;
  category: string;
  dueDate: string;
  daysUntil: number;
  status: ObligationStatus;
}

export interface PortfolioDTO {
  generatedAt: string;
  totals: { contracts: number; reviewed: number; signed: number; openReviewFindings: number };
  /** Current version of each contract the caller can access. */
  riskBySeverity: PortfolioSeverityRow[];
  counterparties: PortfolioCounterpartyRow[];
  mostNegotiated: PortfolioNegotiatedRow[];
  volume: PortfolioVolumeRow[];
  turnaround: PortfolioTurnaround;
  drift: PortfolioDriftSeries[];
  renewals: PortfolioRenewalRow[];
  statuses: Partial<Record<ContractStatus, number>>;
  note: string;
}

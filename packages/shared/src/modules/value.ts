// Phase 13 — V: answer feedback, value realisation (per-activity time assumptions, hours saved, cost avoided, the value
// report) and adoption analytics (daily rollup: funnel, active users, seats, breadth, cohorts, quality rates).
import { z } from 'zod';
import type { PersonRefDTO } from './preview-support-p11.js';

// ───────────────────────── Answer feedback ─────────────────────────

/** What a thumbs up / down can be given on. */
export const FEEDBACK_RESOURCE_TYPES = ['message', 'grid_cell', 'contract_finding', 'research_report', 'agent_output'] as const;
export type FeedbackResourceType = (typeof FEEDBACK_RESOURCE_TYPES)[number];

/** The product feature each resource belongs to (used for "rate by feature"). */
export const FEEDBACK_FEATURES = ['assist', 'grid', 'contract', 'research', 'agent'] as const;
export type FeedbackFeature = (typeof FEEDBACK_FEATURES)[number];
export const FEEDBACK_FEATURE_OF: Record<FeedbackResourceType, FeedbackFeature> = {
  message: 'assist', grid_cell: 'grid', contract_finding: 'contract', research_report: 'research', agent_output: 'agent',
};

export const FEEDBACK_REASONS = ['inaccurate', 'missing_citation', 'wrong_source', 'not_useful', 'other'] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];
export type FeedbackRating = 'up' | 'down';

export const SubmitFeedbackSchema = z.object({
  resourceType: z.enum(FEEDBACK_RESOURCE_TYPES),
  resourceId: z.string().uuid(),
  rating: z.enum(['up', 'down']),
  /** Only kept for a thumbs down. */
  reasons: z.array(z.enum(FEEDBACK_REASONS)).max(FEEDBACK_REASONS.length).default([]),
  comment: z.string().trim().max(2000).default(''),
});
export type SubmitFeedbackInput = z.infer<typeof SubmitFeedbackSchema>;

export const MyFeedbackQuerySchema = z.object({
  resourceType: z.enum(FEEDBACK_RESOURCE_TYPES),
  /** The container: thread (message), grid (grid_cell), contract (contract_finding), research run, agent run. */
  scopeId: z.string().uuid(),
});

/** The caller's own feedback on one resource. */
export interface MyFeedbackDTO {
  resourceType: FeedbackResourceType;
  resourceId: string;
  rating: FeedbackRating;
  reasons: FeedbackReason[];
  comment: string;
  updatedAt: string;
}

export const FeedbackInsightsQuerySchema = z.object({
  days: z.string().max(4).optional(),
  feature: z.enum(FEEDBACK_FEATURES).optional(),
});

export interface FeedbackItemDTO {
  id: string;
  feature: FeedbackFeature;
  resourceType: FeedbackResourceType;
  resourceId: string;
  scopeId: string | null;
  /** In-app path to the item (thread, grid, contract, research report, agent run). */
  link: string | null;
  rating: FeedbackRating;
  reasons: FeedbackReason[];
  comment: string;
  model: string | null;
  promptVersion: string | null;
  user: PersonRefDTO | null;
  evalCaseId: string | null;
  createdAt: string;
}

export interface FeedbackInsightsDTO {
  days: number;
  total: number;
  up: number;
  down: number;
  /** Share of thumbs up (0..1), null when there is no feedback. */
  score: number | null;
  byFeature: { feature: FeedbackFeature; up: number; down: number; score: number | null }[];
  byReason: { reason: FeedbackReason; count: number }[];
  /** Most recent thumbs down first. */
  recentNegative: FeedbackItemDTO[];
}

export interface FeedbackEvalCaseDTO {
  evalSetId: string;
  evalSetName: string;
  evalCaseId: string;
  /** True when the item had already been turned into a case (nothing new was created). */
  existing: boolean;
}

// ───────────────────────── Value realisation ─────────────────────────

/** Activities that save time, each counted from what the product recorded (see VALUE_ACTIVITY_SOURCES). */
export const VALUE_ACTIVITIES = [
  'contract_first_pass', 'nda_review', 'grid_review_document', 'research_memo', 'chronology_build',
  'intake_triage', 'assist_answer', 'draft', 'agent_task', 'cite_check', 'translation', 'ask_legal_answer',
] as const;
export type ValueActivity = (typeof VALUE_ACTIVITIES)[number];

/**
 * Documented defaults: minutes a lawyer would typically spend on one unit of the activity without Edura. They are
 * deliberately conservative mid-points of published practitioner surveys and design-partner timings; replace them with
 * the team's own timed samples (basis "timed_sample") for a report you present externally.
 */
export const DEFAULT_VALUE_MINUTES: Record<ValueActivity, number> = {
  contract_first_pass: 90, // first-pass review of a commercial contract against the playbook
  nda_review: 30, // review of a standard NDA against the playbook
  grid_review_document: 15, // extracting the review-table questions from one document by hand
  research_memo: 120, // first draft of a cited research memo
  chronology_build: 180, // building a dated chronology from a document set
  intake_triage: 15, // reading, classifying and routing one intake request
  assist_answer: 6, // finding and checking one cited answer in the documents
  draft: 45, // first draft of a document or email
  agent_task: 45, // a multi-step task run by an agent or workflow
  cite_check: 30, // checking the authorities cited in a memo or brief
  translation: 20, // a working translation of a legal document
  ask_legal_answer: 15, // a business question answered by self-service instead of a lawyer
};

/** What each activity counts (shown next to the assumption). English; the UI has translated labels. */
export const VALUE_ACTIVITY_SOURCES: Record<ValueActivity, string> = {
  contract_first_pass: 'Playbook review runs on contracts that are not NDAs',
  nda_review: 'Playbook review runs on contracts whose type mentions NDA or non-disclosure',
  grid_review_document: 'Documents (rows) with answered review-table cells',
  research_memo: 'Research reports completed',
  chronology_build: 'Chronology extraction runs',
  intake_triage: 'Intake requests received',
  assist_answer: 'Assist answers',
  draft: 'Assist drafts',
  agent_task: 'Agent and workflow runs completed',
  cite_check: 'Cite checks run',
  translation: 'Assist translations',
  ask_legal_answer: 'Ask Legal questions answered without an intake request',
};

export const VALUE_BASES = ['default', 'team_estimate', 'timed_sample'] as const;
export type ValueBasis = (typeof VALUE_BASES)[number];
export const VALUE_RATE_BASES = ['none', 'blended', 'outside_counsel'] as const;
export type ValueRateBasis = (typeof VALUE_RATE_BASES)[number];

const activityAssumption = z.object({
  minutes: z.number().min(0).max(2400),
  enabled: z.boolean().default(true),
  basis: z.enum(VALUE_BASES).default('default'),
  /** How many tasks were timed (basis timed_sample). */
  sampleSize: z.number().int().min(0).max(100_000).nullable().default(null),
});
export type ValueActivityAssumption = z.infer<typeof activityAssumption>;

export const ValueAssumptionsSchema = z.object({
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()).default('USD'),
  /** Which rate turns hours into cost avoided: none (hours only), the team's blended rate, or outside counsel's. */
  rateBasis: z.enum(VALUE_RATE_BASES).default('blended'),
  blendedHourlyRate: z.number().min(0).max(100_000).default(250),
  outsideCounselHourlyRate: z.number().min(0).max(100_000).default(600),
  activities: z.object(Object.fromEntries(VALUE_ACTIVITIES.map((a) => [a, activityAssumption])) as Record<ValueActivity, typeof activityAssumption>),
});
export type ValueAssumptions = z.infer<typeof ValueAssumptionsSchema>;

export const DEFAULT_VALUE_ASSUMPTIONS: ValueAssumptions = {
  currency: 'USD',
  rateBasis: 'blended',
  blendedHourlyRate: 250,
  outsideCounselHourlyRate: 600,
  activities: Object.fromEntries(VALUE_ACTIVITIES.map((a) => [a, { minutes: DEFAULT_VALUE_MINUTES[a], enabled: true, basis: 'default', sampleSize: null }])) as ValueAssumptions['activities'],
};

export interface ValueAssumptionsDTO {
  settings: ValueAssumptions;
  /** False when the workspace never saved assumptions (defaults are shown). */
  configured: boolean;
  updatedAt: string | null;
  updatedBy: PersonRefDTO | null;
  defaults: ValueAssumptions;
  sources: Record<ValueActivity, string>;
}

export const ValueQuerySchema = z.object({ days: z.string().max(4).optional() });
export const ValueReportQuerySchema = z.object({ days: z.string().max(4).optional(), format: z.enum(['docx', 'pptx']) });

export interface ValueActivityRowDTO {
  activity: ValueActivity;
  count: number;
  minutes: number;
  hours: number;
  costAvoided: number | null;
}

export interface ValueSummaryDTO {
  days: number;
  from: string;
  to: string;
  currency: string;
  rateBasis: ValueRateBasis;
  /** Hourly rate used for cost avoided (null when rateBasis is none). */
  rate: number | null;
  configured: boolean;
  activities: number;
  hoursSaved: number;
  costAvoided: number | null;
  byActivity: ValueActivityRowDTO[];
}

export interface ValueBreakdownRowDTO { key: string; label: string; count: number; hours: number; costAvoided: number | null }

export interface IntakeSlaRowDTO {
  key: string;
  label: string;
  requests: number;
  resolved: number;
  medianFirstResponseHours: number | null;
  medianResolutionHours: number | null;
  /** Requests whose SLA can be judged (resolved with a due date, or still open past it). */
  measured: number;
  met: number;
  /** met / measured (0..1), null when nothing can be judged. */
  rate: number | null;
}

/** Intake service levels for requests received in the period (first response = first reply to the requester). */
export interface IntakeSlaDTO extends Omit<IntakeSlaRowDTO, 'key' | 'label'> {
  open: number;
  openOverdue: number;
  byType: IntakeSlaRowDTO[];
  byPriority: IntakeSlaRowDTO[];
}

export interface ValueReportDTO {
  current: ValueSummaryDTO;
  previous: ValueSummaryDTO;
  /** Relative change from the previous period (null when the previous period had none). */
  change: { hours: number | null; activities: number | null; costAvoided: number | null };
  /** Hours saved per week (ISO week start, YYYY-MM-DD). */
  weekly: { week: string; hours: number }[];
  /** Practice area of the activity's matter (template), else the person's profile; "Unassigned" when neither. */
  byPracticeArea: ValueBreakdownRowDTO[];
  /** Top matters; activities without a matter are summed in the "no matter" row (key ""). */
  byMatter: ValueBreakdownRowDTO[];
  indicators: {
    intakeResolved: number;
    intakeDueResolved: number;
    intakeSlaMet: number;
    /** Share of resolved requests with a due date resolved on time (0..1), null when none. */
    intakeSlaAttainment: number | null;
    findingsAccepted: number;
    findingsRejected: number;
    playbookAcceptanceRate: number | null;
    contractsReviewed: number;
    reviewers: number;
    contractsPerReviewer: number | null;
  };
  intake: IntakeSlaDTO;
  caveat: string;
}

export const VALUE_CAVEAT = 'These figures are estimates. Hours saved are the counted activities multiplied by the minutes per activity configured for this workspace, and cost avoided multiplies those hours by the configured hourly rate. They are not timesheet data; calibrate the assumptions with timed samples before relying on them.';

// ───────────────────────── Adoption analytics ─────────────────────────

export const ADOPTION_FUNNEL_STEPS = ['joined', 'first_upload', 'first_cited_answer', 'first_review', 'five_active_days'] as const;
export type AdoptionFunnelStep = (typeof ADOPTION_FUNNEL_STEPS)[number];

export const AdoptionQuerySchema = z.object({ days: z.string().max(4).optional() });

export interface AdoptionFunnelStepDTO {
  /** A funnel step, or an `activation.*` checklist event when the workspace records them. */
  step: string;
  users: number;
  /** Share of joined members (0..1). */
  rate: number | null;
  /** Median hours from joining to the step (null when nobody reached it). */
  medianHours: number | null;
}

export interface AdoptionDTO {
  days: number;
  /** When the daily rollup last ran for this workspace (null = never: refresh to compute). */
  lastRollupAt: string | null;
  funnel: AdoptionFunnelStepDTO[];
  /** Checklist steps from `activation.*` audit events (empty when none were recorded). */
  checklist: AdoptionFunnelStepDTO[];
  active: { day: string; dau: number; wau: number; mau: number }[];
  wau: number;
  mau: number;
  seats: { members: number; active: number; paid: number | null; utilisation: number | null };
  breadth: { average: number; distribution: { features: string; users: number }[]; byFeature: { feature: string; users: number }[] };
  /** Weekly cohorts by first activity; retention[k] = share active in week k after the cohort week (null = not yet). */
  cohorts: { week: string; size: number; retention: (number | null)[] }[];
  intakeSla: { due: number; met: number; rate: number | null };
  /** Intake service levels for requests received in the period. */
  intake: IntakeSlaDTO;
  playbook: { accepted: number; rejected: number; rate: number | null };
  citations: { total: number; verified: number; rate: number | null };
  feedback: { up: number; down: number; score: number | null };
}

/** Workspace metrics stored per day by the rollup (adoption_daily.metrics). */
export interface AdoptionDailyMetrics {
  dau: number;
  wau: number;
  mau: number;
  members: number;
  activeSeats30: number;
  paidSeats: number | null;
  intakeDue: number;
  intakeMet: number;
  findingsAccepted: number;
  findingsRejected: number;
  citations: number;
  citationsVerified: number;
  feedbackUp: number;
  feedbackDown: number;
}

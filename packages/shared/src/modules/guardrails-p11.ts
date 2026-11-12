// Phase 11 — B5: agent guardrails (output validators on agent / workflow steps), agent simulation (test sets run in a
// sandbox and scored) and regional deployments (region directory and cross-region home-realm lookup).
import { z } from 'zod';

// ───────────────────────── Guardrails ─────────────────────────

export const GUARDRAIL_KINDS = [
  'citation_coverage', 'unsupported_citations', 'pii', 'required_sections', 'length', 'banned_phrases', 'llm_judge',
] as const;
export type GuardrailKind = (typeof GUARDRAIL_KINDS)[number];

/** warn: flag the output; retry: run the step again once with the failure as feedback (then warn); block: the step fails. */
export const GUARDRAIL_POLICIES = ['warn', 'retry', 'block'] as const;
export type GuardrailPolicy = (typeof GUARDRAIL_POLICIES)[number];

/** deliverable: only the final output is checked; every_step: also every analysis / draft step. */
export const GUARDRAIL_SCOPES = ['deliverable', 'every_step'] as const;
export type GuardrailScope = (typeof GUARDRAIL_SCOPES)[number];

export const GUARDRAIL_TARGET_TYPES = ['workspace', 'custom_agent', 'workflow'] as const;
export type GuardrailTargetType = (typeof GUARDRAIL_TARGET_TYPES)[number];

const validatorId = z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/);
const base = {
  id: validatorId,
  enabled: z.boolean().default(true),
  policy: z.enum(GUARDRAIL_POLICIES).default('warn'),
};

export const GuardrailValidatorSchema = z.discriminatedUnion('kind', [
  /** Share of factual sentences that carry a citation marker. */
  z.object({ ...base, kind: z.literal('citation_coverage'), threshold: z.number().min(0).max(1).default(0.8) }),
  /** Citations whose passage does not support the statement (the citation verifier). */
  z.object({ ...base, kind: z.literal('unsupported_citations'), maxUnsupported: z.number().int().min(0).max(50).default(0), countPartial: z.boolean().default(false) }),
  /** Personal data in the output (the DLP engine; empty detectors = the workspace DLP policy, or the default detectors). */
  z.object({ ...base, kind: z.literal('pii'), detectors: z.array(z.string().trim().min(1).max(60)).max(20).default([]) }),
  /** Headings that must appear (fromTemplate: also the agent's output-template headings). */
  z.object({ ...base, kind: z.literal('required_sections'), sections: z.array(z.string().trim().min(1).max(200)).max(30).default([]), fromTemplate: z.boolean().default(true) }),
  z.object({ ...base, kind: z.literal('length'), minWords: z.number().int().min(0).max(200_000).optional(), maxWords: z.number().int().min(1).max(200_000).optional() }),
  z.object({
    ...base, kind: z.literal('banned_phrases'),
    phrases: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
    /** Regular expressions (case-insensitive), 300 characters at most. */
    patterns: z.array(z.string().min(1).max(300)).max(20).default([]),
  }),
  /** A fast-tier model grades the output against custom criteria (score 1-5). */
  z.object({ ...base, kind: z.literal('llm_judge'), criteria: z.string().trim().min(3).max(4000), minScore: z.number().int().min(1).max(5).default(3) }),
]);
export type GuardrailValidator = z.infer<typeof GuardrailValidatorSchema>;

export const GuardrailConfigSchema = z.object({
  enabled: z.boolean().default(true),
  scope: z.enum(GUARDRAIL_SCOPES).default('deliverable'),
  /** Agents and workflows: also apply the workspace defaults (a validator with the same id here overrides the default). */
  inheritDefaults: z.boolean().default(true),
  validators: z.array(GuardrailValidatorSchema).max(20).default([]),
}).refine((c) => new Set(c.validators.map((v) => v.id)).size === c.validators.length, { message: 'Validator ids must be unique', path: ['validators'] });
export type GuardrailConfig = z.infer<typeof GuardrailConfigSchema>;

export const EMPTY_GUARDRAIL_CONFIG: GuardrailConfig = { enabled: true, scope: 'deliverable', inheritDefaults: true, validators: [] };

export type GuardrailCheckStatus = 'pass' | 'fail' | 'skipped' | 'error';
export interface GuardrailCheckResult {
  validatorId: string;
  kind: GuardrailKind;
  policy: GuardrailPolicy;
  status: GuardrailCheckStatus;
  /** One line for the chip tooltip / detail list (English; the web labels the kind itself). */
  message: string;
  details?: string[];
  /** The measured value (coverage ratio, word count, judge score, …) when there is one. */
  metric?: number | null;
  /** Where the validator came from: the workspace defaults or the agent / workflow itself. */
  source?: 'workspace' | 'target';
}

/** Overall status of one evaluation: pass (all passed), warn (a warn / exhausted-retry failure), fail (blocked). */
export type GuardrailStatus = 'pass' | 'warn' | 'fail';
/** What the runner did: accepted, accepted with a flag, re-ran the step with feedback, or failed the step. */
export type GuardrailOutcome = 'pass' | 'warn' | 'retry' | 'block';

export interface GuardrailEvaluationDTO {
  id: string;
  runId: string;
  planStepId: string | null;
  stepTitle: string;
  attempt: number;
  status: GuardrailStatus;
  outcome: GuardrailOutcome;
  results: GuardrailCheckResult[];
  createdAt: string;
}

export type SandboxSideEffectKind = 'connector_call' | 'file_save' | 'office_edit' | 'domain_event' | 'question';
export interface SandboxSideEffectDTO { kind: SandboxSideEffectKind; label: string; detail: string | null; planStepId: string | null }

export interface RunGuardrailsDTO {
  runId: string;
  /** none: no guardrails applied to this run. */
  status: GuardrailStatus | 'none';
  evaluations: GuardrailEvaluationDTO[];
  /** True for simulation (sandbox) runs; sideEffects lists what would have happened. */
  sandbox: boolean;
  sideEffects: SandboxSideEffectDTO[];
}

export interface GuardrailPolicyDTO {
  targetType: GuardrailTargetType;
  targetId: string | null;
  config: GuardrailConfig;
  /** The workspace defaults (shown read-only on agents and workflows). */
  defaults: GuardrailConfig;
  /** What runs will apply (defaults merged when inherited). */
  effective: (GuardrailValidator & { source: 'workspace' | 'target' })[];
  canEdit: boolean;
  updatedAt: string | null;
  updatedByName: string | null;
}

/** Guardrail summary per run, for run history lists. */
export interface RunGuardrailSummaryDTO { runId: string; status: GuardrailStatus; passed: number; warned: number; failed: number }

// ───────────────────────── Simulation ─────────────────────────

export const SIMULATION_TARGET_TYPES = ['custom_agent', 'workflow'] as const;
export type SimulationTargetType = (typeof SIMULATION_TARGET_TYPES)[number];

export const SIMULATION_MAX_CASES = 25;

export const SimulationCaseSchema = z.object({
  id: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(1).max(200),
  /** What to ask this time (agents: the task; workflows: added to the run). */
  task: z.string().trim().max(20_000).default(''),
  inputs: z.record(z.string(), z.string().max(5000)).default({}),
  fileIds: z.array(z.string().uuid()).max(20).default([]),
  projectIds: z.array(z.string().uuid()).max(5).default([]),
  /** Points a good answer makes (each judged as met / missed). */
  expectedPoints: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  /** Extra grading criteria for the judge. */
  rubric: z.string().trim().max(4000).default(''),
});
export type SimulationCase = z.infer<typeof SimulationCaseSchema>;

export const SaveTestSetSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(''),
  cases: z.array(SimulationCaseSchema).min(1).max(SIMULATION_MAX_CASES),
  /** Minimum judge score (1-5) for a case to pass. */
  passScore: z.number().int().min(1).max(5).default(3),
}).refine((s) => new Set(s.cases.map((c) => c.id)).size === s.cases.length, { message: 'Case ids must be unique', path: ['cases'] });
export type SaveTestSetInput = z.infer<typeof SaveTestSetSchema>;

export const StartSimulationSchema = z.object({
  testSetId: z.string().uuid(),
  /** Agents: the versions to run (default: the current draft, plus the published version when it differs). */
  versions: z.array(z.number().int().positive()).min(1).max(2).optional(),
});
export type StartSimulationInput = z.infer<typeof StartSimulationSchema>;

export interface TestSetDTO {
  id: string;
  targetType: SimulationTargetType;
  targetId: string;
  name: string;
  description: string;
  cases: SimulationCase[];
  passScore: number;
  createdByName: string | null;
  updatedAt: string;
  lastRun: { id: string; status: SimulationRunStatus; passRate: number | null; createdAt: string } | null;
}

export type SimulationRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
export type SimulationResultStatus = 'pending' | 'running' | 'passed' | 'failed' | 'error';

export interface SimulationJudgeDTO { score: number; reasoning: string; met: string[]; missed: string[] }

export interface SimulationResultDTO {
  id: string;
  caseId: string;
  caseName: string;
  version: number;
  status: SimulationResultStatus;
  runId: string | null;
  passed: boolean | null;
  score: number | null;
  guardrailStatus: GuardrailStatus | 'none';
  guardrails: GuardrailCheckResult[];
  judge: SimulationJudgeDTO | null;
  sideEffects: SandboxSideEffectDTO[];
  outputExcerpt: string;
  credits: number;
  durationMs: number | null;
  error: string | null;
}

export interface SimulationVersionSummaryDTO {
  version: number;
  /** draft = the current (unpublished) version; published = the approved version. */
  label: 'draft' | 'published' | 'current' | 'other';
  cases: number;
  passed: number;
  failed: number;
  errors: number;
  passRate: number | null;
  avgScore: number | null;
  credits: number;
}

export interface SimulationRunDTO {
  id: string;
  testSetId: string;
  targetType: SimulationTargetType;
  targetId: string;
  status: SimulationRunStatus;
  versions: number[];
  summary: { versions: SimulationVersionSummaryDTO[]; credits: number; costUsd: number };
  results: SimulationResultDTO[];
  /** The previous completed run of the same test set (single-version runs compare against it). */
  baseline: { runId: string; createdAt: string; versions: number[]; results: Pick<SimulationResultDTO, 'caseId' | 'version' | 'passed' | 'score'>[] } | null;
  error: string | null;
  createdByName: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

// ───────────────────────── Regional deployments ─────────────────────────

export interface RegionEntryDTO { id: string; label: string; appUrl: string; apiUrl: string; current: boolean }
export interface RegionDirectoryDTO {
  /** This instance's region (EDURA_REGION), or null for a single-region deployment. */
  currentRegion: string | null;
  /** True when the directory lists more than one region: the login page asks for the email first. */
  multiRegion: boolean;
  regions: RegionEntryDTO[];
}

export const HomeRealmQuerySchema = z.object({
  /** sha256 hex of "edura-home-realm:" + the lower-case email domain. */
  domainHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export interface HomeRealmAnswerDTO { region: string | null; claimed: boolean }

export const ResolveRegionSchema = z.object({ email: z.string().trim().email().max(320) });
export interface ResolveRegionDTO {
  /** The region the email belongs to (this one when unknown). */
  region: string | null;
  local: boolean;
  /** The other region's sign-in page when the email lives there. */
  redirectUrl: string | null;
}

export interface WorkspaceRegionDTO {
  region: string;
  instanceRegion: string | null;
  multiRegion: boolean;
  appUrl: string | null;
  /** Base URL of the public API for this workspace's region (…/api/v1). */
  apiBaseUrl: string | null;
  regions: RegionEntryDTO[];
}

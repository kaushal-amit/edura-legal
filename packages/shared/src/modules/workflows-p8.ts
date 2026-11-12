// Phase 8 — F: workflow builder depth (branches, optional steps, file output, deep analysis, connector steps),
// conversational agent / workflow editing with reviewable diffs, and the agent-run retry policy. Owned by agent F.
import { z } from 'zod';

// ───────────────────────── Retry policy ─────────────────────────

export const RetryPolicySchema = z.object({
  /** Total attempts per step, including the first (1 = no retry). */
  maxAttempts: z.number().int().min(1).max(6).default(3),
  /** Wait before the first retry; doubled (× multiplier) for each further retry. */
  backoffMs: z.number().int().min(0).max(120_000).default(2000),
  multiplier: z.number().min(1).max(5).default(2),
  /** Upper bound for a single wait. */
  maxBackoffMs: z.number().int().min(0).max(300_000).default(30_000),
});
export type RetryPolicy = z.infer<typeof RetryPolicySchema>;
export const DEFAULT_RETRY_POLICY: RetryPolicy = RetryPolicySchema.parse({});

/** Wait before retry number `retry` (1-based), with up to 20% jitter when `jitter` is given (0..1). */
export function retryDelay(policy: RetryPolicy, retry: number, jitter = 0): number {
  const base = policy.backoffMs * Math.pow(policy.multiplier, Math.max(0, retry - 1));
  return Math.round(Math.min(policy.maxBackoffMs, base) * (1 + 0.2 * jitter));
}

/** One recorded retry (an `agent_steps` row of kind `retry`, and the `attempts` list of the step's worker row). */
export interface StepAttemptDTO { attempt: number; error: string; transient: boolean; delayMs: number; at: string }

// ───────────────────────── Branch conditions ─────────────────────────

export const BRANCH_RULE_OPERATORS = ['contains', 'not_contains', 'equals', 'matches', 'is_empty', 'not_empty', 'greater_than', 'less_than'] as const;
export type BranchRuleOperator = (typeof BRANCH_RULE_OPERATORS)[number];

export const BranchConditionSchema = z.discriminatedUnion('mode', [
  /** The model answers a yes/no question about the step's output (structured: answer + reason). */
  z.object({ mode: z.literal('model'), stepId: z.string().min(1).max(80), question: z.string().trim().min(3).max(2000) }),
  /** A deterministic rule on the step's output text. */
  z.object({
    mode: z.literal('rule'), stepId: z.string().min(1).max(80), operator: z.enum(BRANCH_RULE_OPERATORS),
    value: z.string().max(2000).default(''), caseSensitive: z.boolean().default(false),
  }),
]);
export type BranchCondition = z.infer<typeof BranchConditionSchema>;

/** Evaluate a rule condition against a step's output text. `matches` is a regular expression (invalid → false). */
export function evaluateBranchRule(c: Extract<BranchCondition, { mode: 'rule' }>, text: string): { answer: boolean; reason: string } {
  const norm = (s: string) => (c.caseSensitive ? s : s.toLowerCase());
  const t = norm(text ?? '');
  const v = norm(c.value ?? '');
  const num = (s: string) => { const m = /-?\d[\d,]*(?:\.\d+)?/.exec(s); return m ? Number(m[0].replace(/,/g, '')) : NaN; };
  let answer = false;
  switch (c.operator) {
    case 'contains': answer = !!v && t.includes(v); break;
    case 'not_contains': answer = !v || !t.includes(v); break;
    case 'equals': answer = t.trim() === v.trim(); break;
    case 'matches':
      try { answer = new RegExp(c.value, c.caseSensitive ? '' : 'i').test(text ?? ''); } catch { answer = false; }
      break;
    case 'is_empty': answer = !t.trim(); break;
    case 'not_empty': answer = !!t.trim(); break;
    case 'greater_than': { const a = num(t); const b = Number(v); answer = Number.isFinite(a) && Number.isFinite(b) && a > b; break; }
    case 'less_than': { const a = num(t); const b = Number(v); answer = Number.isFinite(a) && Number.isFinite(b) && a < b; break; }
  }
  const label: Record<BranchRuleOperator, string> = {
    contains: 'contains', not_contains: 'does not contain', equals: 'equals', matches: 'matches', is_empty: 'is empty',
    not_empty: 'is not empty', greater_than: 'is greater than', less_than: 'is less than',
  };
  const needsValue = !['is_empty', 'not_empty'].includes(c.operator);
  return { answer, reason: `Rule: the output of "${c.stepId}" ${label[c.operator]}${needsValue ? ` "${c.value}"` : ''} → ${answer ? 'yes' : 'no'}.` };
}

// ───────────────────────── Generated-file steps ─────────────────────────

export const FILE_OUTPUT_FORMATS = ['docx', 'xlsx', 'pptx', 'pdf'] as const;
export type FileOutputFormat = (typeof FILE_OUTPUT_FORMATS)[number];

/** What a file-output step records in its worker row (and the run page lists). */
export interface GeneratedFileDTO { fileId: string; name: string; format: FileOutputFormat; projectId: string | null; sizeBytes: number }

// ───────────────────────── Conversational editing (agents and workflows) ─────────────────────────

export const PROPOSAL_RESOURCE_TYPES = ['custom_agent', 'workflow'] as const;
export type ProposalResourceType = (typeof PROPOSAL_RESOURCE_TYPES)[number];
export const PROPOSAL_KINDS = ['edit', 'improve'] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export type ProposalStatus = 'proposed' | 'accepted' | 'rejected' | 'stale';

export const CreateProposalSchema = z.object({
  /** 'edit': change it as the message says. 'improve': the model reviews it (and its recent runs) and proposes improvements. */
  kind: z.enum(PROPOSAL_KINDS).default('edit'),
  message: z.string().trim().max(4000).default(''),
  /** Build on an earlier, still open proposal (a follow-up turn of the conversation). */
  basedOn: z.string().uuid().optional(),
}).refine((b) => b.kind === 'improve' || b.message.length >= 3, { message: 'Say what to change', path: ['message'] });
export type CreateProposalInput = z.infer<typeof CreateProposalSchema>;

/** One changed field (agents) or step (workflows) of a proposal. */
export interface ProposalDiffEntry {
  path: string;
  label: string;
  change: 'added' | 'removed' | 'changed';
  before: string | null;
  after: string | null;
}

export interface ProposalRecommendation { title: string; detail: string; applied: boolean }

export interface ProposalDTO {
  id: string;
  resourceType: ProposalResourceType;
  resourceId: string;
  kind: ProposalKind;
  message: string;
  status: ProposalStatus;
  baseVersion: number;
  rationale: string;
  recommendations: ProposalRecommendation[];
  diff: ProposalDiffEntry[];
  /** The full proposed configuration (custom agent) or definition (workflow). */
  proposed: unknown;
  basedOn: string | null;
  createdBy: string;
  createdAt: string;
  decidedAt: string | null;
}

const show = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v;
  return JSON.stringify(v, null, 1);
};
/** Key-order independent JSON (so a re-serialised object compares equal). */
const stable = (v: unknown): string => JSON.stringify(v ?? null, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y !== undefined).sort(([a], [b]) => a.localeCompare(b))) : x));
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

/** Field-level diff of two custom-agent configurations. */
export function diffAgentConfigs(before: Record<string, unknown>, after: Record<string, unknown>): ProposalDiffEntry[] {
  const labels: Record<string, string> = {
    name: 'Name', description: 'Description', instructions: 'Instructions', inputs: 'Input fields', knowledge: 'Knowledge',
    outputTemplate: 'Output template', nudges: 'Nudges', parallel: 'Parallel review',
  };
  const out: ProposalDiffEntry[] = [];
  for (const key of Object.keys(labels)) {
    if (key === 'inputs') {
      const a = (before.inputs ?? []) as { key: string; label?: string }[];
      const b = (after.inputs ?? []) as { key: string; label?: string }[];
      for (const f of b) {
        const old = a.find((x) => x.key === f.key);
        if (!old) out.push({ path: `inputs.${f.key}`, label: `Input field "${f.label ?? f.key}"`, change: 'added', before: null, after: show(f) });
        else if (!same(old, f)) out.push({ path: `inputs.${f.key}`, label: `Input field "${f.label ?? f.key}"`, change: 'changed', before: show(old), after: show(f) });
      }
      for (const f of a) if (!b.some((x) => x.key === f.key)) out.push({ path: `inputs.${f.key}`, label: `Input field "${f.label ?? f.key}"`, change: 'removed', before: show(f), after: null });
      continue;
    }
    if (!same(before[key], after[key])) {
      out.push({ path: key, label: labels[key]!, change: before[key] === undefined ? 'added' : after[key] === undefined ? 'removed' : 'changed', before: show(before[key]), after: show(after[key]) });
    }
  }
  return out;
}

/** Step-level diff of two workflow definitions (steps matched by id), plus run settings. */
export function diffWorkflowDefinitions(before: { steps: { id: string; title?: string; type?: string }[] } & Record<string, unknown>, after: { steps: { id: string; title?: string; type?: string }[] } & Record<string, unknown>): ProposalDiffEntry[] {
  const out: ProposalDiffEntry[] = [];
  const a = new Map(before.steps.map((s) => [s.id, s]));
  const b = new Map(after.steps.map((s) => [s.id, s]));
  after.steps.forEach((s, i) => {
    const old = a.get(s.id);
    const label = `Step ${i + 1}: ${s.title ?? s.id}`;
    if (!old) out.push({ path: `steps.${s.id}`, label, change: 'added', before: null, after: show(s) });
    else if (!same(old, s)) out.push({ path: `steps.${s.id}`, label, change: 'changed', before: show(old), after: show(s) });
  });
  for (const s of before.steps) if (!b.has(s.id)) out.push({ path: `steps.${s.id}`, label: `Step: ${s.title ?? s.id}`, change: 'removed', before: show(s), after: null });
  const order = (d: { steps: { id: string }[] }) => d.steps.map((s) => s.id).filter((id) => a.has(id) && b.has(id)).join(',');
  if (order(before) !== order(after)) out.push({ path: 'steps.order', label: 'Step order', change: 'changed', before: before.steps.map((s) => s.title ?? s.id).join(' → '), after: after.steps.map((s) => s.title ?? s.id).join(' → ') });
  for (const key of ['modelTier', 'acceptedFileTypes', 'maxFiles', 'retry']) {
    if (!same(before[key], after[key])) out.push({ path: key, label: key === 'retry' ? 'Retry policy' : key, change: before[key] === undefined ? 'added' : after[key] === undefined ? 'removed' : 'changed', before: show(before[key]), after: show(after[key]) });
  }
  return out;
}

// ───────────────────────── Runtime step control ─────────────────────────

/** Skip an optional step of a running (or paused) run before it starts. */
export const SkipStepSchema = z.object({ reason: z.string().trim().max(300).default('') });

// ───────────────────────── Definition checks ─────────────────────────

/**
 * Cross-step problems the schema cannot express: duplicate ids, branches that point at unknown or earlier steps or at
 * a step after nothing, and file outputs / branch conditions reading a later step. Empty when the definition is sound.
 */
export function workflowDefinitionProblems(def: { steps: { id: string; type: string; title?: string; [k: string]: unknown }[] }): string[] {
  const out: string[] = [];
  const index = new Map<string, number>();
  def.steps.forEach((s, i) => { if (index.has(s.id)) out.push(`Step id "${s.id}" is used twice`); else index.set(s.id, i); });
  def.steps.forEach((s, i) => {
    const name = `"${s.title || s.id}"`;
    const before = (id: string, what: string) => {
      const j = index.get(id);
      if (j === undefined) out.push(`${name} ${what} "${id}", which does not exist`);
      else if (j >= i) out.push(`${name} ${what} "${id}", which comes after it`);
    };
    if (s.type === 'branch') {
      const c = s.condition as { stepId?: string } | undefined;
      if (c?.stepId) before(c.stepId, 'decides on');
      for (const id of [...((s.ifTrue as string[]) ?? []), ...((s.ifFalse as string[]) ?? [])]) {
        const j = index.get(id);
        if (j === undefined) out.push(`${name} refers to step "${id}", which does not exist`);
        else if (j <= i) out.push(`${name} can only skip later steps ("${id}" comes before it)`);
      }
    }
    if (s.type === 'file_output' && typeof s.fromStepId === 'string' && s.fromStepId) before(s.fromStepId, 'saves the output of');
  });
  return out;
}

// ───────────────────────── Model tiers per step ─────────────────────────

/**
 * The model tier a workflow step runs on. Analysis steps use their own tier and drafting always uses the deep tier,
 * so the workflow-level tier is only the default for the editor, never a promise about every step. The runner and
 * the run page both read this so the label matches what actually runs.
 */
export function workflowStepTier(step: { type: string; modelTier?: string }): 'deep' | 'standard' | 'fast' | null {
  if (step.type === 'llm') return (step.modelTier as 'deep' | 'standard' | 'fast' | undefined) ?? 'standard';
  if (step.type === 'draft') return 'deep';
  return null;
}

/** Distinct tiers a workflow will use for its model steps, deepest first (falls back to the workflow default). */
export function workflowPlannedTiers(def: { modelTier?: string; steps: Array<{ type: string; modelTier?: string }> }): Array<'deep' | 'standard' | 'fast'> {
  const set = new Set<'deep' | 'standard' | 'fast'>();
  for (const s of def.steps) { const t = workflowStepTier(s); if (t) set.add(t); }
  if (!set.size && def.modelTier) set.add(def.modelTier as 'deep' | 'standard' | 'fast');
  return (['deep', 'standard', 'fast'] as const).filter((t) => set.has(t));
}

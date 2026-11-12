// Phase 11 — B5: guardrail policy. Runs the validators on a step output and decides what the runner does:
// accept (pass), accept with a flag (warn), run the step once more with the failures as feedback (retry), or fail the
// step (block). A retry happens at most once; a check that still fails after it is flagged (or blocks, if it blocks).
import {
  EMPTY_GUARDRAIL_CONFIG,
  type GuardrailCheckResult, type GuardrailConfig, type GuardrailOutcome, type GuardrailScope, type GuardrailStatus, type GuardrailValidator,
} from '@edura/shared';
import { runValidator, type ValidatorContext } from './validators.js';

export type SourcedValidator = GuardrailValidator & { source: 'workspace' | 'target' };

export interface EffectiveGuardrails {
  scope: GuardrailScope;
  validators: SourcedValidator[];
}

/**
 * What a run applies: the target's own configuration, plus the workspace defaults when it inherits them (a target
 * validator with the same id replaces the default). A disabled configuration applies nothing. Disabled validators drop out.
 */
export function mergeGuardrails(defaults: GuardrailConfig | null, own: GuardrailConfig | null): EffectiveGuardrails {
  const d = defaults ?? EMPTY_GUARDRAIL_CONFIG;
  if (own && !own.enabled) return { scope: own.scope, validators: [] };
  const fromDefaults: SourcedValidator[] = d.enabled && (!own || own.inheritDefaults)
    ? d.validators.map((v) => ({ ...v, source: 'workspace' as const })) : [];
  const fromOwn: SourcedValidator[] = (own?.validators ?? []).map((v) => ({ ...v, source: 'target' as const }));
  const ownIds = new Set(fromOwn.map((v) => v.id));
  const validators = [...fromDefaults.filter((v) => !ownIds.has(v.id)), ...fromOwn].filter((v) => v.enabled);
  return { scope: own?.scope ?? d.scope, validators };
}

export async function evaluateGuardrails(validators: SourcedValidator[], ctx: ValidatorContext): Promise<GuardrailCheckResult[]> {
  const out = await Promise.all(validators.map(async (v) => ({ ...(await runValidator(v, ctx)), source: v.source })));
  return out;
}

/** The runner's decision for an evaluation on attempt `attempt` (1-based); one retry is allowed. */
export function decideGuardrails(results: GuardrailCheckResult[], attempt: number): { outcome: GuardrailOutcome; status: GuardrailStatus } {
  const failing = results.filter((r) => r.status === 'fail');
  if (failing.some((r) => r.policy === 'block')) return { outcome: 'block', status: 'fail' };
  if (failing.some((r) => r.policy === 'retry') && attempt < 2) return { outcome: 'retry', status: 'warn' };
  if (failing.length) return { outcome: 'warn', status: 'warn' };
  return { outcome: 'pass', status: 'pass' };
}

/** Feedback appended to the step instructions for the retry. */
export function guardrailFeedback(results: GuardrailCheckResult[]): string {
  const lines = results.filter((r) => r.status === 'fail').map((r) => {
    const d = r.details?.length ? ` (${r.details.slice(0, 5).join('; ')})` : '';
    return `- ${r.kind.replace(/_/g, ' ')}: ${r.message}${d}`;
  });
  return [
    'A quality check rejected your previous answer for this step. Write it again and fix these problems:',
    ...lines,
    'Keep everything that was correct. Cite every factual statement with the [[c:N]] markers of the evidence, and never invent a citation.',
  ].join('\n');
}

/** Why a step was blocked, for the run error. */
export function blockReason(stepTitle: string, results: GuardrailCheckResult[]): string {
  const blocking = results.filter((r) => r.status === 'fail' && r.policy === 'block');
  return `Blocked by a guardrail on "${stepTitle}": ${blocking.map((r) => `${r.kind.replace(/_/g, ' ')}: ${r.message}`).join('; ')}`.slice(0, 1800);
}

export interface GuardedEvaluation { attempt: number; status: GuardrailStatus; outcome: GuardrailOutcome; results: GuardrailCheckResult[] }

/**
 * Produces an output, checks it, and applies the policy: on `retry` it produces once more with the feedback.
 * Returns the accepted value (or the last one, when blocked) with every evaluation made.
 */
export async function guardOutput<T>(a: {
  validators: SourcedValidator[];
  produce: (feedback: string | null, attempt: number) => Promise<{ value: T; text: string } | null>;
  context: (text: string) => ValidatorContext;
  onEvaluation?: (e: GuardedEvaluation) => Promise<void> | void;
}): Promise<{ value: T | null; text: string; final: GuardedEvaluation | null; evaluations: GuardedEvaluation[] }> {
  const evaluations: GuardedEvaluation[] = [];
  let feedback: string | null = null;
  let last: { value: T; text: string } | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const produced = await a.produce(feedback, attempt);
    // Nothing to check (the step failed or was skipped): keep what the step returned.
    if (!produced) return { value: last?.value ?? null, text: last?.text ?? '', final: evaluations[evaluations.length - 1] ?? null, evaluations };
    last = produced;
    const results = await evaluateGuardrails(a.validators, a.context(produced.text));
    const d = decideGuardrails(results, attempt);
    const e: GuardedEvaluation = { attempt, ...d, results };
    evaluations.push(e);
    await a.onEvaluation?.(e);
    if (d.outcome !== 'retry') return { value: produced.value, text: produced.text, final: e, evaluations };
    feedback = guardrailFeedback(results);
  }
  return { value: last?.value ?? null, text: last?.text ?? '', final: evaluations[evaluations.length - 1] ?? null, evaluations };
}

/** The overall status of several evaluations (a run): the latest evaluation per step counts. */
export function overallGuardrailStatus(evals: { planStepId: string | null; status: GuardrailStatus; attempt: number }[]): GuardrailStatus | 'none' {
  if (!evals.length) return 'none';
  const latest = new Map<string, GuardrailStatus>();
  for (const e of [...evals].sort((x, y) => x.attempt - y.attempt)) latest.set(e.planStepId ?? 'final', e.status);
  const s = [...latest.values()];
  if (s.includes('fail')) return 'fail';
  if (s.includes('warn')) return 'warn';
  return 'pass';
}

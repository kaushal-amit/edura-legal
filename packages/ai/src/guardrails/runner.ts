// Phase 11 — B5: guardrails inside an agent / workflow run (used by the RunExecutor in ../agents). Loads what the run
// applies, checks step outputs, records every evaluation (guardrail_checks + an agent_steps row the run page shows) and
// tells the executor whether to accept, retry or block. Also the sandbox helpers for simulation runs.
import { agentSteps, getDb, guardrailChecks } from '@edura/db';
import type { CustomAgentRunLink, GuardrailCheckResult, ModelTier, PlanStep, SandboxSideEffectKind, StreamEvent } from '@edura/shared';
import { buildCitations, type CitationRegistry } from '../citations.js';
import { audit } from '../context.js';
import type { UsageContext } from '../llm/index.js';
import { loadDlpPolicy } from '../security/filter.js';
import { verifyCitations } from '../verify.js';
import { effectiveGuardrails } from './config.js';
import { blockReason, guardOutput, type EffectiveGuardrails, type GuardedEvaluation } from './engine.js';
import { judgeAgainstCriteria } from './judge.js';
import type { DlpRules, ValidatorContext } from './validators.js';

/** Keys a simulation run keeps in `agent_runs.context` (it has no metadata column). */
export interface SimulationRunLink { simulationRunId: string; simulationCaseId: string; sandbox: true }

export function simulationLinkOf(context: unknown): SimulationRunLink | null {
  const c = (context ?? {}) as Partial<SimulationRunLink>;
  return c.sandbox === true && typeof c.simulationRunId === 'string' ? { simulationRunId: c.simulationRunId, simulationCaseId: String(c.simulationCaseId ?? ''), sandbox: true } : null;
}

/** Kinds of plan steps whose text output can be checked when the scope is every_step. */
const CHECKED_KINDS = new Set(['analyze', 'draft', 'deep_analysis', 'llm']);

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class RunGuard {
  private db = getDb();
  private cfg: EffectiveGuardrails = { scope: 'deliverable', validators: [] };
  private dlp: DlpRules | null = null;
  /** Set when a step was blocked: the run fails with this reason. */
  blocked: string | null = null;

  constructor(private a: {
    run: { id: string; workspaceId: string; userId: string; workflowId: string | null; context: unknown };
    custom: CustomAgentRunLink | null;
    template: () => string | null;
    registry: CitationRegistry;
    allowed: () => ModelTier[] | undefined;
    usage: () => UsageContext;
    emit: (e: StreamEvent) => void;
    nextOrdinal: () => number;
  }) {}

  async init(): Promise<void> {
    const target = this.a.run.workflowId ? { type: 'workflow' as const, id: this.a.run.workflowId }
      : this.a.custom ? { type: 'custom_agent' as const, id: this.a.custom.customAgentId } : null;
    try {
      this.cfg = await effectiveGuardrails(this.a.run.workspaceId, target);
    } catch (err) {
      console.warn('[ai] guardrails not loaded:', errMsg(err));
      this.cfg = { scope: 'deliverable', validators: [] };
    }
    if (this.cfg.validators.some((v) => v.kind === 'pii' && !v.detectors.length)) {
      const p = await loadDlpPolicy(this.a.run.workspaceId).catch(() => null);
      this.dlp = p && p.mode !== 'off' && (p.detectors.length || p.customPatterns.length)
        ? { detectors: p.detectors, customPatterns: p.customPatterns, allowList: p.allowList } : null;
    }
  }

  get active(): boolean { return this.cfg.validators.length > 0; }

  /** Is this step checked? The deliverable always; other analysis / draft steps when the scope is every_step. */
  applies(step: Pick<PlanStep, 'id' | 'kind'>, isDeliverable: boolean): boolean {
    if (!this.active) return false;
    return isDeliverable || (this.cfg.scope === 'every_step' && CHECKED_KINDS.has(step.kind));
  }

  private context(text: string): ValidatorContext {
    const usage = this.a.usage();
    return {
      text,
      template: this.a.template(),
      dlp: this.dlp,
      verify: async (t) => {
        const build = buildCitations(t, this.a.registry);
        const cites = await verifyCitations(build, this.a.registry, { allowed: this.a.allowed(), usage });
        const unsupported: string[] = []; const partial: string[] = [];
        let total = 0;
        for (const c of cites) {
          for (const ch of c.checks ?? []) {
            total++;
            if (ch.verification === 'unsupported') unsupported.push(ch.claim);
            else if (ch.verification === 'partial') partial.push(ch.claim);
          }
          if (!c.checks?.length) { total++; if (c.verification === 'unsupported') unsupported.push(c.quote); else if (c.verification === 'partial') partial.push(c.quote); }
        }
        return { total, unsupported, partial };
      },
      judge: (criteria, t) => judgeAgainstCriteria({ criteria, output: t, allowed: this.a.allowed(), usage }),
    };
  }

  private async record(step: Pick<PlanStep, 'id' | 'title'> | null, title: string, e: GuardedEvaluation): Promise<void> {
    const r = this.a.run;
    const counts = summarize(e.results);
    try {
      await this.db.insert(guardrailChecks).values({
        workspaceId: r.workspaceId, runId: r.id, planStepId: step?.id ?? null, stepTitle: title.slice(0, 300), attempt: e.attempt,
        status: e.status, outcome: e.outcome, results: e.results,
      });
      await this.db.insert(agentSteps).values({
        runId: r.id, planStepId: step?.id ?? null, ordinal: this.a.nextOrdinal(), kind: 'guardrail',
        label: `Guardrails${e.attempt > 1 ? ` (attempt ${e.attempt})` : ''}: ${counts}`.slice(0, 300),
        input: { attempt: e.attempt }, output: { status: e.status, outcome: e.outcome, summary: describe(e), results: e.results },
      });
    } catch (err) {
      console.warn('[ai] guardrail result not recorded:', errMsg(err));
    }
    this.a.emit({ type: 'status', label: e.outcome === 'retry' ? `Guardrails: retrying "${title}" with feedback` : `Guardrails: ${counts}` });
    if (e.outcome === 'block') {
      await audit({
        workspaceId: r.workspaceId, userId: r.userId, action: 'guardrails.block', resourceType: 'agent_run', resourceId: r.id,
        metadata: { planStepId: step?.id ?? null, validators: e.results.filter((x) => x.status === 'fail' && x.policy === 'block').map((x) => x.validatorId) },
      });
    }
  }

  /**
   * Produces the step output under the guardrails (one retry with feedback when a retry validator fails).
   * `produce` returns null when the step did not produce a checkable output (error, skipped, paused).
   */
  async run<T>(step: Pick<PlanStep, 'id' | 'title'> | null, title: string, produce: (feedback: string | null, attempt: number) => Promise<{ value: T; text: string } | null>): Promise<{ value: T | null; blocked: string | null }> {
    const r = await guardOutput({
      validators: this.cfg.validators,
      produce,
      context: (t) => this.context(t),
      onEvaluation: (e) => this.record(step, title, e),
    });
    if (r.final?.outcome === 'block') {
      const reason = blockReason(title, r.final.results);
      this.blocked ??= reason;
      return { value: r.value, blocked: reason };
    }
    return { value: r.value, blocked: null };
  }
}

function summarize(results: GuardrailCheckResult[]): string {
  const pass = results.filter((r) => r.status === 'pass').length;
  const fail = results.filter((r) => r.status === 'fail').length;
  const other = results.length - pass - fail;
  return [`${pass} passed`, fail ? `${fail} failed` : null, other ? `${other} not run` : null].filter(Boolean).join(', ');
}

function describe(e: GuardedEvaluation): string {
  const failed = e.results.filter((r) => r.status === 'fail');
  if (!failed.length) return 'All checks passed';
  const what = failed.map((r) => `${r.kind.replace(/_/g, ' ')} (${r.policy}): ${r.message}`).join('; ');
  const action = e.outcome === 'block' ? 'Blocked' : e.outcome === 'retry' ? 'Retrying with feedback' : 'Accepted with a warning';
  return `${action}. ${what}`;
}

// ───────────────────────── sandbox (simulation runs) ─────────────────────────

/** Records what a simulation run would have done (an agent_steps row of kind 'sandbox'); nothing is executed. */
export async function recordSandboxEffect(a: {
  runId: string; ordinal: number; planStepId: string | null; kind: SandboxSideEffectKind; label: string; detail?: string | null;
}): Promise<void> {
  await getDb().insert(agentSteps).values({
    runId: a.runId, planStepId: a.planStepId, ordinal: a.ordinal, kind: 'sandbox', label: `Simulation: ${a.label}`.slice(0, 300),
    input: { effect: a.kind }, output: { status: 'stubbed', effect: a.kind, summary: a.detail ?? a.label },
  }).catch((err) => console.warn('[ai] sandbox effect not recorded:', errMsg(err)));
}

// Phase 11 — B5: agent simulation. Runs every case of a test set against one or two versions of a custom agent (or the
// current version of a workflow) in a sandbox: side-effecting steps are recorded and never executed (no connector
// actions, no Vault writes, no file versions, no webhooks; questions are answered automatically). Each result is
// scored by the guardrails and a fast-tier judge against the case's expected points and rubric. Model calls go through
// callLLM as usual, so they are metered, limited and consume AI credits like any run.
import {
  agentRuns, agentSteps, and, asc, customAgents, eq, getDb, guardrailChecks, simulationResults, simulationRuns, workflows,
} from '@edura/db';
import {
  CREDIT_USD, WorkflowDefinitionSchema,
  type CustomAgentRunContext, type GuardrailCheckResult, type GuardrailStatus, type ModelTier, type PlanStep, type SandboxSideEffectDTO,
  type SandboxSideEffectKind, type SimulationCase, type SimulationResultStatus, type SimulationVersionSummaryDTO,
} from '@edura/shared';
import { agentConfig, agentConfigAt, agentMeta } from '../agent-builder/access.js';
import { buildCustomAgentPlan, normaliseAgentInputs } from '../agent-builder/plan.js';
import { executeAgentRun, workflowToPlan } from '../agents/index.js';
import { creditGuard, creditsForTokens } from '../billing-p11/credits.js';
import { audit, loadSettings } from '../context.js';
import { withUsageMeter } from '../llm/meter.js';
import { overallGuardrailStatus } from './engine.js';
import { judgeSimulationCase } from './judge.js';
import type { SimulationRunLink } from './runner.js';

type SimRow = typeof simulationRuns.$inferSelect;
type ResultRow = typeof simulationResults.$inferSelect;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export interface SimulationProgress { type: 'simulation.progress'; simulationRunId: string; done: number; total: number; status: string }

async function isSimCancelled(id: string): Promise<boolean> {
  const [r] = await getDb().select({ status: simulationRuns.status }).from(simulationRuns).where(eq(simulationRuns.id, id)).limit(1);
  return !r || r.status === 'cancelled';
}

/** Creates the sandboxed agent run of one case (status running, plan ready: simulations skip plan approval). */
async function createSandboxRun(sim: SimRow, c: SimulationCase, version: number): Promise<{ runId: string; version: number }> {
  const db = getDb();
  const userId = sim.createdBy;
  if (!userId) throw new Error('The person who started this simulation no longer exists');
  const link: SimulationRunLink = { simulationRunId: sim.id, simulationCaseId: c.id, sandbox: true };
  const known = sim.contexts[String(version)] ?? { sources: [], projectIds: [], fileIds: [] };
  if (sim.targetType === 'custom_agent') {
    const [row] = await db.select().from(customAgents).where(and(eq(customAgents.id, sim.targetId), eq(customAgents.workspaceId, sim.workspaceId))).limit(1);
    if (!row) throw new Error('The agent was deleted');
    const config = agentConfigAt(row, version) ?? (version === row.version ? agentConfig(row) : null);
    if (!config) throw new Error(`Version ${version} of the agent is no longer available`);
    const { inputs } = normaliseAgentInputs(config.inputs, c.inputs);
    const task = c.task.trim() || config.description.trim() || `Run ${config.name}`;
    const steps = buildCustomAgentPlan(config, inputs, task);
    const context: CustomAgentRunContext & SimulationRunLink = {
      sources: [...new Set(known.sources)] as CustomAgentRunContext['sources'],
      projectIds: [...new Set([...c.projectIds, ...known.projectIds])],
      fileIds: [...new Set([...c.fileIds, ...known.fileIds])],
      customAgentId: row.id, customAgentVersion: version, customAgentName: config.name, ...link,
    };
    const [run] = await db.insert(agentRuns).values({
      workspaceId: sim.workspaceId, userId, threadId: null, task: `${config.name}: ${task}`.slice(0, 20_000),
      context, inputs, status: 'running', plan: steps,
    }).returning({ id: agentRuns.id });
    await db.insert(agentSteps).values({
      runId: run!.id, planStepId: null, ordinal: 0, kind: 'llm', label: `Simulation: "${c.name}" with agent "${config.name}" (version ${version})`.slice(0, 300),
      input: { task, customAgentId: row.id, version, simulationRunId: sim.id, caseId: c.id }, output: { steps, sandbox: true }, model: null, durationMs: 0,
    });
    return { runId: run!.id, version };
  }
  const [wf] = await db.select().from(workflows).where(eq(workflows.id, sim.targetId)).limit(1);
  if (!wf || (wf.workspaceId && wf.workspaceId !== sim.workspaceId)) throw new Error('The workflow was deleted');
  const def = WorkflowDefinitionSchema.safeParse(wf.definition);
  if (!def.success) throw new Error('The workflow definition is not valid');
  const inputs = Object.fromEntries(Object.entries(c.inputs).map(([k, v]) => [k, String(v).slice(0, 5000)]));
  const steps: PlanStep[] = workflowToPlan(def.data, inputs);
  const task = c.task.trim() ? `${wf.name}: ${c.task.trim()}` : wf.name;
  const context = { sources: [] as CustomAgentRunContext['sources'], projectIds: c.projectIds, fileIds: c.fileIds, ...link };
  const [run] = await db.insert(agentRuns).values({
    workspaceId: sim.workspaceId, userId, threadId: null, workflowId: wf.id, task: task.slice(0, 20_000),
    context, inputs, status: 'running', plan: steps,
  }).returning({ id: agentRuns.id });
  await db.insert(agentSteps).values({
    runId: run!.id, planStepId: null, ordinal: 0, kind: 'llm', label: `Simulation: "${c.name}" with workflow "${wf.name}" (version ${wf.version})`.slice(0, 300),
    input: { task, workflowId: wf.id, version: wf.version, simulationRunId: sim.id, caseId: c.id }, output: { steps, sandbox: true }, model: null, durationMs: 0,
  });
  return { runId: run!.id, version: wf.version };
}

/** Guardrail results and sandbox effects recorded on a run. */
export async function runQualityRecord(runId: string): Promise<{ status: GuardrailStatus | 'none'; latest: GuardrailCheckResult[]; sideEffects: SandboxSideEffectDTO[] }> {
  const db = getDb();
  const checks = await db.select().from(guardrailChecks).where(eq(guardrailChecks.runId, runId)).orderBy(asc(guardrailChecks.createdAt));
  const latestByStep = new Map<string, GuardrailCheckResult[]>();
  for (const c of checks) latestByStep.set(c.planStepId ?? 'final', c.results);
  const effects = await db.select({ planStepId: agentSteps.planStepId, label: agentSteps.label, output: agentSteps.output, input: agentSteps.input })
    .from(agentSteps).where(and(eq(agentSteps.runId, runId), eq(agentSteps.kind, 'sandbox'))).orderBy(asc(agentSteps.ordinal));
  return {
    status: overallGuardrailStatus(checks.map((c) => ({ planStepId: c.planStepId, status: c.status, attempt: c.attempt }))),
    latest: [...latestByStep.values()].flat(),
    sideEffects: effects.map((e) => ({
      kind: ((e.input as { effect?: string } | null)?.effect ?? 'connector_call') as SandboxSideEffectKind,
      label: e.label.replace(/^Simulation:\s*/, ''),
      detail: String((e.output as { summary?: unknown } | null)?.summary ?? '') || null,
      planStepId: e.planStepId,
    })),
  };
}

async function runCase(sim: SimRow, res: ResultRow, c: SimulationCase, allowed: ModelTier[] | undefined): Promise<void> {
  const db = getDb();
  const t0 = Date.now();
  await db.update(simulationResults).set({ status: 'running', updatedAt: new Date() }).where(eq(simulationResults.id, res.id));
  await withUsageMeter(async (meter) => {
    const credits = () => round4(meter.calls.reduce((n, u) => n + creditsForTokens(u.tier, u.inputTokens, u.outputTokens), 0));
    let runId: string | null = null;
    try {
      const created = await createSandboxRun(sim, c, res.version);
      runId = created.runId;
      await db.update(simulationResults).set({ agentRunId: runId, version: created.version, updatedAt: new Date() }).where(eq(simulationResults.id, res.id));
      await executeAgentRun(runId, () => undefined);
      const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, runId)).limit(1);
      const q = await runQualityRecord(runId);
      const output = run?.output ?? '';
      const completed = run?.status === 'completed';
      const judge = completed && output.trim()
        ? await judgeSimulationCase({
          task: c.task || run!.task, expectedPoints: c.expectedPoints, rubric: c.rubric, output, allowed,
          usage: { workspaceId: sim.workspaceId, userId: sim.createdBy, feature: 'simulation' },
        })
        : null;
      const blockedByGuardrail = q.status === 'fail';
      const passed = completed && !blockedByGuardrail && !!judge && judge.score >= sim.passScore;
      const status: SimulationResultStatus = completed || blockedByGuardrail ? (passed ? 'passed' : 'failed') : 'error';
      await db.update(simulationResults).set({
        status, passed: status === 'error' ? null : passed, score: judge?.score ?? null,
        guardrailStatus: q.status, guardrails: q.latest, judge, sideEffects: q.sideEffects,
        outputExcerpt: output.slice(0, 4000), credits: credits(), durationMs: Date.now() - t0,
        error: status === 'error' || blockedByGuardrail ? (run?.error ?? `The run ended as ${run?.status ?? 'unknown'}`).slice(0, 2000) : null,
        updatedAt: new Date(),
      }).where(eq(simulationResults.id, res.id));
    } catch (err) {
      await db.update(simulationResults).set({
        status: 'error', passed: null, error: errMsg(err).slice(0, 2000), credits: credits(), durationMs: Date.now() - t0, agentRunId: runId, updatedAt: new Date(),
      }).where(eq(simulationResults.id, res.id));
    }
  });
}

/** Per-version summary and totals of a simulation's results. */
export function summarizeSimulation(results: Pick<ResultRow, 'version' | 'status' | 'score' | 'credits'>[], versions: number[], labels: Record<number, SimulationVersionSummaryDTO['label']>): { versions: SimulationVersionSummaryDTO[]; credits: number; costUsd: number } {
  const out = versions.map((v): SimulationVersionSummaryDTO => {
    const rs = results.filter((r) => r.version === v);
    const passed = rs.filter((r) => r.status === 'passed').length;
    const failed = rs.filter((r) => r.status === 'failed').length;
    const errors = rs.filter((r) => r.status === 'error').length;
    const scored = rs.filter((r) => typeof r.score === 'number') as { score: number }[];
    const decided = passed + failed + errors;
    return {
      version: v, label: labels[v] ?? 'other', cases: rs.length, passed, failed, errors,
      passRate: decided ? round4(passed / decided) : null,
      avgScore: scored.length ? Math.round((scored.reduce((n, r) => n + r.score, 0) / scored.length) * 100) / 100 : null,
      credits: round4(rs.reduce((n, r) => n + Number(r.credits ?? 0), 0)),
    };
  });
  const credits = round4(out.reduce((n, v) => n + v.credits, 0));
  return { versions: out, credits, costUsd: round4(credits * CREDIT_USD) };
}

/** Version labels for a summary: an agent's draft (current) and published (approved) versions. */
export async function simulationVersionLabels(sim: Pick<SimRow, 'targetType' | 'targetId' | 'versions'>): Promise<Record<number, SimulationVersionSummaryDTO['label']>> {
  const labels: Record<number, SimulationVersionSummaryDTO['label']> = {};
  if (sim.targetType !== 'custom_agent') { for (const v of sim.versions) labels[v] = 'current'; return labels; }
  const [row] = await getDb().select().from(customAgents).where(eq(customAgents.id, sim.targetId)).limit(1);
  const approved = row ? agentMeta(row).approvedVersion : null;
  for (const v of sim.versions) labels[v] = v === approved ? 'published' : row && v === row.version ? 'draft' : 'other';
  return labels;
}

/** Runs a queued simulation (the worker's eval queue, action 'simulation'). Never throws for a case failure. */
export async function runSimulation(simulationRunId: string, opts: { emit?: (e: SimulationProgress) => void } = {}): Promise<void> {
  const db = getDb();
  const [sim] = await db.select().from(simulationRuns).where(eq(simulationRuns.id, simulationRunId)).limit(1);
  if (!sim || (sim.status !== 'queued' && sim.status !== 'running')) return;
  await db.update(simulationRuns).set({ status: 'running', startedAt: sim.startedAt ?? new Date() }).where(eq(simulationRuns.id, sim.id));
  const settings = await loadSettings(sim.workspaceId).catch(() => null);
  const results = await db.select().from(simulationResults).where(eq(simulationResults.simulationRunId, sim.id));
  const order = new Map(sim.cases.map((c, i) => [c.id, i]));
  const todo = results.filter((r) => r.status === 'pending' || r.status === 'running')
    .sort((a, b) => a.version - b.version || (order.get(a.caseId) ?? 0) - (order.get(b.caseId) ?? 0));
  let error: string | null = null;
  let done = results.length - todo.length;
  for (const r of todo) {
    if (await isSimCancelled(sim.id)) break;
    const c = sim.cases.find((x) => x.id === r.caseId);
    if (!c) { await db.update(simulationResults).set({ status: 'error', error: 'The case was removed' }).where(eq(simulationResults.id, r.id)); continue; }
    try {
      // Runs consume AI credits: stop when the workspace has none left (or is suspended).
      await creditGuard({ workspaceId: sim.workspaceId, userId: sim.createdBy, feature: 'simulation', tier: 'standard', task: 'agent_analyze' });
    } catch (err) {
      error = errMsg(err);
      break;
    }
    await runCase(sim, r, c, settings?.allowedModelTiers);
    done++;
    opts.emit?.({ type: 'simulation.progress', simulationRunId: sim.id, done, total: results.length, status: 'running' });
  }
  const final = await db.select().from(simulationResults).where(eq(simulationResults.simulationRunId, sim.id));
  if (error) {
    await db.update(simulationResults).set({ status: 'error', error: error.slice(0, 2000), updatedAt: new Date() })
      .where(and(eq(simulationResults.simulationRunId, sim.id), eq(simulationResults.status, 'pending')));
  }
  const summary = summarizeSimulation(await db.select().from(simulationResults).where(eq(simulationResults.simulationRunId, sim.id)), sim.versions, await simulationVersionLabels(sim));
  const cancelled = await isSimCancelled(sim.id);
  await db.update(simulationRuns).set({
    status: cancelled ? 'cancelled' : error ? 'failed' : 'completed', summary, error, finishedAt: new Date(),
  }).where(eq(simulationRuns.id, sim.id));
  if (cancelled) {
    await db.update(simulationResults).set({ status: 'error', error: 'Cancelled', updatedAt: new Date() })
      .where(and(eq(simulationResults.simulationRunId, sim.id), eq(simulationResults.status, 'pending')));
  }
  await audit({
    workspaceId: sim.workspaceId, userId: sim.createdBy, action: 'simulation.run', resourceType: sim.targetType, resourceId: sim.targetId,
    metadata: { simulationRunId: sim.id, op: 'finished', cases: final.length, credits: summary.credits, error },
  });
  opts.emit?.({ type: 'simulation.progress', simulationRunId: sim.id, done: final.length, total: final.length, status: cancelled ? 'cancelled' : error ? 'failed' : 'completed' });
}

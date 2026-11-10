import { agentRuns, getDb } from '@edura/db';
import type { ModelTier, PlanStep, QueryContext, WorkflowDefinition, WorkflowStep } from '@edura/shared';
import { extractJson } from '../json.js';
import { callLLM, type UsageContext } from '../llm/index.js';
import { PLAN_SYSTEM } from '../prompts.js';
import { modelFor } from '../routing.js';

export const PLAN_KINDS = ['retrieve', 'analyze', 'grid', 'ask_user', 'draft'] as const;

export function normalisePlanSteps(raw: { title?: unknown; detail?: unknown; kind?: unknown }[]): PlanStep[] {
  return raw.slice(0, 6).map((s, i) => {
    const kind = String(s.kind ?? 'analyze').toLowerCase();
    return {
      id: `s${i + 1}`,
      title: String(s.title ?? `Step ${i + 1}`).slice(0, 200),
      detail: s.detail ? String(s.detail).slice(0, 2000) : undefined,
      kind: (PLAN_KINDS as readonly string[]).includes(kind) ? kind : 'analyze',
      status: 'pending' as const,
    };
  });
}

function fallbackPlan(task: string): PlanStep[] {
  return normalisePlanSteps([
    { title: 'Gather relevant material', detail: `Search the selected documents and sources for: ${task.slice(0, 300)}`, kind: 'retrieve' },
    { title: 'Analyse the material', detail: 'Identify the provisions and authorities relevant to the task and assess them.', kind: 'analyze' },
    { title: 'Prepare the deliverable', detail: 'Write the final work product with citations.', kind: 'draft' },
  ]);
}

/** Deep-tier planner: 3-5 typed steps for a task. */
export async function generatePlan(a: {
  task: string; context: QueryContext; allowed?: ModelTier[]; usage: UsageContext; signal?: AbortSignal; memory?: string;
}): Promise<{ title: string; steps: PlanStep[] }> {
  const scope = [
    a.context.projectIds.length ? `Vault projects selected: ${a.context.projectIds.length}` : null,
    a.context.fileIds.length ? `Specific files selected: ${a.context.fileIds.length}` : null,
    a.context.sources.length ? `Public sources enabled: ${a.context.sources.join(', ')}` : 'No public sources enabled.',
  ].filter(Boolean).join('\n');
  const res = await callLLM({
    task: 'plan', tier: 'deep', model: modelFor('deep', a.allowed), system: PLAN_SYSTEM,
    systemDynamic: a.memory || undefined,
    messages: [{ role: 'user', content: `Task:\n${a.task}\n\nContext:\n${scope}` }],
    maxTokens: 4000, signal: a.signal, mock: { query: a.task },
  }, a.usage);
  const parsed = extractJson<{ title?: string; steps?: { title?: string; detail?: string; kind?: string }[] }>(res.text);
  const steps = parsed?.steps?.length ? normalisePlanSteps(parsed.steps) : fallbackPlan(a.task);
  return { title: parsed?.title ? String(parsed.title) : a.task.slice(0, 80), steps };
}

/** Map a workflow step to a plan step (same id so execution can find the definition). */
export function workflowStepToPlan(step: WorkflowStep, inputs: Record<string, string>): PlanStep {
  switch (step.type) {
    case 'input':
      return { id: step.id, title: step.title, detail: step.prompt, kind: inputs[step.id] ? 'input' : 'ask_user', status: 'pending' };
    case 'retrieve':
      return { id: step.id, title: step.title, detail: step.query, kind: 'retrieve', status: 'pending' };
    case 'llm':
      return { id: step.id, title: step.title, detail: step.prompt, kind: 'analyze', status: 'pending' };
    case 'grid':
      return { id: step.id, title: step.title, detail: step.columns.map((c) => c.title).join(', '), kind: 'grid', status: 'pending' };
    case 'checkpoint':
      return { id: step.id, title: step.title, detail: step.instructions, kind: 'checkpoint', status: 'pending' };
    case 'draft':
      return { id: step.id, title: step.title, detail: step.prompt, kind: 'draft', status: 'pending' };
  }
}

export function workflowToPlan(def: WorkflowDefinition, inputs: Record<string, string>): PlanStep[] {
  return def.steps.map((s) => workflowStepToPlan(s, inputs));
}

/** Create an agent run awaiting approval (used by Assist when it proposes a plan). */
export async function createPlanRun(a: {
  workspaceId: string; userId: string; threadId: string | null; task: string; context: QueryContext; steps: PlanStep[];
}): Promise<{ runId: string; steps: PlanStep[] }> {
  const [row] = await getDb().insert(agentRuns).values({
    workspaceId: a.workspaceId, userId: a.userId, threadId: a.threadId, task: a.task, context: a.context,
    status: 'awaiting_approval', plan: a.steps,
  }).returning({ id: agentRuns.id });
  return { runId: row!.id, steps: a.steps };
}

import { agentRuns, getDb } from '@edura/db';
import type { ModelTier, PlanStep, QueryContext, WorkflowDefinition, WorkflowStep } from '@edura/shared';
import { extractJson } from '../json.js';
import { callLLM, type UsageContext } from '../llm/index.js';
import { PLAN_SYSTEM } from '../prompts.js';
import { modelFor } from '../routing.js';

// Phase 8 — F: 'edit_file' edits the Word / Excel / PowerPoint files in scope in place (new versions).
export const PLAN_KINDS = ['retrieve', 'analyze', 'grid', 'ask_user', 'draft', 'edit_file'] as const;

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

/** Longest value substituted into a plan label; the plan is a summary, not the full answer. */
const PLAN_INPUT_CHARS = 200;

/**
 * Fill {{inputs.key}} (and the short {{key}} form) in plan text with the run inputs provided so far. Values are
 * flattened to one line and capped; a value is never re-scanned for placeholders. Unknown keys stay as written
 * (they are filled once the user answers).
 */
export function fillPlanInputs(text: string, inputs: Record<string, string>): string {
  return text.replace(/\{\{\s*(?:inputs\.)?([\w-]+)\s*\}\}/g, (m, k: string) => {
    const v = inputs[k];
    if (v === undefined || v === '') return m;
    const flat = v.replace(/\s+/g, ' ').trim();
    return flat.length > PLAN_INPUT_CHARS ? `${flat.slice(0, PLAN_INPUT_CHARS - 1)}…` : flat;
  });
}

/** Map a workflow step to a plan step (same id so execution can find the definition). */
export function workflowStepToPlan(step: WorkflowStep, inputs: Record<string, string>): PlanStep {
  const base = (kind: string, detail: string | undefined): PlanStep => ({
    id: step.id, title: fillPlanInputs(step.title, inputs), ...(detail !== undefined ? { detail: fillPlanInputs(detail, inputs) } : {}), kind, status: 'pending',
    ...(step.optional ? { optional: true } : {}), // Phase 8 — F
  });
  switch (step.type) {
    case 'input': return base(inputs[step.id] ? 'input' : 'ask_user', step.prompt);
    case 'retrieve': return base('retrieve', step.query);
    case 'llm': return base('analyze', step.prompt);
    case 'grid': return base('grid', step.columns.map((c) => c.title).join(', '));
    case 'checkpoint': return base('checkpoint', step.instructions);
    case 'draft': return base('draft', step.prompt);
    // Phase 8 — F
    case 'branch': return base('branch', step.condition.mode === 'model' ? step.condition.question : `Rule on "${step.condition.stepId}": ${step.condition.operator} ${step.condition.value}`.trim());
    case 'file_output': return base('file_output', `Save as .${step.format}${step.fileName ? `: ${step.fileName}` : ''}`);
    case 'deep_analysis': return base('deep_analysis', step.question);
    case 'connector': return base('connector', step.instructions || `Call ${step.tool}`);
    case 'office_edit': return base('edit_file', step.instructions);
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

import { agentRuns, agentSteps, getDb } from '@edura/db';
import {
  CUSTOM_AGENT_CONFIRM_LABELS,
  type CustomAgentConfig, type CustomAgentInputField, type CustomAgentRunContext, type PlanStep, type QueryContext,
} from '@edura/shared';
import {
  agentConfig, agentConfigAt, filterKnowledgeForRunner, levelAtLeast, versionToRun,
  type AgentAccess, type CustomAgentRow,
} from './access.js';

/** Plan step id prefix for a nudge that asks for a missing required input (`in-<fieldKey>`). */
export const INPUT_STEP_PREFIX = 'in-';

/** Keys the agent must have before it proceeds: nudges.requiredInputs plus fields marked required (file fields excluded). */
export function requiredInputKeys(config: CustomAgentConfig): string[] {
  const fields = new Map(config.inputs.map((f) => [f.key, f]));
  const keys = new Set<string>();
  for (const f of config.inputs) if (f.required && f.type !== 'file') keys.add(f.key);
  for (const k of config.nudges.requiredInputs) if (fields.has(k) && fields.get(k)!.type !== 'file') keys.add(k);
  return config.inputs.map((f) => f.key).filter((k) => keys.has(k));
}

/** Inputs as the run stores them (strings): known keys only, checkboxes as yes / no, select values checked. */
export function normaliseAgentInputs(
  fields: CustomAgentInputField[], raw: Record<string, string | boolean | undefined>,
): { inputs: Record<string, string>; errors: string[] } {
  const inputs: Record<string, string> = {};
  const errors: string[] = [];
  for (const f of fields) {
    const v = raw[f.key];
    if (v === undefined || v === null || f.type === 'file') continue;
    if (typeof v === 'boolean') { if (f.type === 'checkbox') inputs[f.key] = v ? 'yes' : 'no'; continue; }
    const s = String(v).trim().slice(0, 5000);
    if (!s) continue;
    if (f.type === 'select' && f.options?.length && !f.options.includes(s)) { errors.push(`"${f.label}" must be one of: ${f.options.join(', ')}`); continue; }
    if (f.type === 'number' && !Number.isFinite(Number(s.replace(/,/g, '')))) { errors.push(`"${f.label}" must be a number`); continue; }
    if (f.type === 'date' && Number.isNaN(Date.parse(s))) { errors.push(`"${f.label}" must be a date`); continue; }
    inputs[f.key] = s;
  }
  return { inputs, errors };
}

/**
 * Inputs written in a prompt as "Label: value" or "key = value" lines (one per line), matched to the
 * agent's fields by key or label (case-insensitive). Used for @-mentions in Assist.
 */
export function parsePromptInputs(fields: CustomAgentInputField[], text: string): Record<string, string> {
  const byName = new Map<string, CustomAgentInputField>();
  for (const f of fields) { byName.set(f.key.toLowerCase(), f); byName.set(f.label.toLowerCase(), f); }
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*[-*]?\s*([^:=\n]{1,120}?)\s*[:=]\s*(.+?)\s*$/);
    if (!m) continue;
    const f = byName.get(m[1]!.trim().toLowerCase());
    if (f && !(f.key in out)) out[f.key] = m[2]!;
  }
  return out;
}

/** Removes the @handle mention from a prompt. */
export function stripMention(text: string, handle: string): string {
  return text.replace(new RegExp(`(^|\\s)@${handle.replace(/[-]/g, '\\-')}(?![a-z0-9-])`, 'i'), '$1').replace(/\s{2,}/g, ' ').trim();
}

/** Deterministic plan for a custom agent: nudges for missing inputs, gather, map or analyze, confirmations, deliverable. */
export function buildCustomAgentPlan(config: CustomAgentConfig, inputs: Record<string, string>, task: string): PlanStep[] {
  const steps: PlanStep[] = [];
  const labels = new Map(config.inputs.map((f) => [f.key, f]));
  for (const key of requiredInputKeys(config)) {
    if (inputs[key]?.trim()) continue;
    const f = labels.get(key)!;
    steps.push({
      id: `${INPUT_STEP_PREFIX}${key}`, kind: 'ask_user', status: 'pending', title: `Provide: ${f.label}`,
      detail: f.type === 'select' && f.options?.length
        ? `${f.help ?? `The agent needs "${f.label}" before it continues.`} Options: ${f.options.join(', ')}.`
        : f.help ?? `The agent needs "${f.label}" before it continues.`,
    });
  }
  const inputText = Object.entries(inputs).map(([k, v]) => `${labels.get(k)?.label ?? k}: ${v}`).join('; ');
  const query = [task, inputText].filter(Boolean).join(' — ').replace(/\s+/g, ' ').slice(0, 480) || config.name;
  steps.push({ id: 'gather', kind: 'retrieve', status: 'pending', title: 'Gather relevant material', detail: query });
  const confirm = new Set(config.nudges.confirmBefore);
  if (config.parallel.enabled && config.parallel.splitBy === 'document') {
    if (confirm.has('document_review')) {
      steps.push({
        id: 'confirm-map', kind: 'checkpoint', status: 'pending', title: `Confirm: ${CUSTOM_AGENT_CONFIRM_LABELS.document_review}`,
        detail: `The agent will now review each document in scope separately, up to ${config.parallel.maxWorkers} at a time.`,
      });
    }
    steps.push({
      id: 'map', kind: 'map', status: 'pending', title: 'Review each document in parallel',
      detail: `Each document is reviewed on its own (up to ${config.parallel.maxWorkers} at a time), with citations.`,
    });
  } else {
    steps.push({ id: 'analyze', kind: 'analyze', status: 'pending', title: 'Analyse the material', detail: 'Apply the agent instructions to the gathered material.' });
  }
  if (confirm.has('final_draft')) {
    steps.push({
      id: 'confirm-draft', kind: 'checkpoint', status: 'pending', title: `Confirm: ${CUSTOM_AGENT_CONFIRM_LABELS.final_draft}`,
      detail: 'Check the analysis so far before the deliverable is written.',
    });
  }
  steps.push({
    id: 'deliver', kind: 'draft', status: 'pending',
    title: config.outputTemplate.trim() ? 'Write the deliverable from the output template' : 'Write the deliverable',
    detail: config.parallel.enabled && config.parallel.splitBy === 'document'
      ? 'Merge the per-document findings into the output template, citing every statement.'
      : 'Write the deliverable, citing every statement.',
  });
  return steps;
}

export interface CreatedCustomAgentRun {
  runId: string;
  steps: PlanStep[];
  version: number;
  config: CustomAgentConfig;
  droppedKnowledge: number;
}

/** Version, configuration, context (with the agent link and the runner's knowledge) and task for a custom-agent run. */
export async function resolveCustomAgentRun(a: {
  workspaceId: string; userId: string; row: CustomAgentRow; access: AgentAccess; task: string; context: QueryContext; test?: boolean;
}): Promise<{ version: number; config: CustomAgentConfig; context: CustomAgentRunContext; task: string; droppedKnowledge: number }> {
  const version = a.test && levelAtLeast(a.access.level, 'edit') ? a.row.version : versionToRun(a.row, a.access);
  const config = agentConfigAt(a.row, version) ?? agentConfig(a.row);
  const { refs, dropped } = await filterKnowledgeForRunner({
    workspaceId: a.workspaceId, userId: a.userId, ownerId: a.row.ownerId,
    refs: { projectIds: config.knowledge.projectIds, fileIds: config.knowledge.fileIds },
  });
  const context: CustomAgentRunContext = {
    sources: [...new Set([...(a.context.sources ?? []), ...config.knowledge.sources])],
    projectIds: [...new Set([...(a.context.projectIds ?? []), ...refs.projectIds])],
    fileIds: [...new Set([...(a.context.fileIds ?? []), ...refs.fileIds])],
    customAgentId: a.row.id, customAgentVersion: version, customAgentName: config.name,
  };
  const task = a.task.trim() || config.description.trim() || `Run ${config.name}`;
  return { version, config, context, task, droppedKnowledge: dropped };
}

/**
 * Creates an agent run for a custom agent, awaiting plan approval. The caller has checked that the user
 * can run the agent and that `context` (the user's own selection) is readable. The agent's knowledge is
 * filtered to what the runner can read; the link to the agent lives in `agent_runs.context`.
 */
export async function createCustomAgentRun(a: {
  workspaceId: string; userId: string; row: CustomAgentRow; access: AgentAccess;
  task: string; inputs: Record<string, string>; context: QueryContext; threadId: string | null; test?: boolean;
}): Promise<CreatedCustomAgentRun> {
  const r = await resolveCustomAgentRun(a);
  const steps = buildCustomAgentPlan(r.config, a.inputs, r.task);
  const db = getDb();
  const [run] = await db.insert(agentRuns).values({
    workspaceId: a.workspaceId, userId: a.userId, threadId: a.threadId, task: `${r.config.name}: ${r.task}`.slice(0, 20_000),
    context: r.context, inputs: a.inputs, status: 'awaiting_approval', plan: steps,
  }).returning({ id: agentRuns.id });
  await db.insert(agentSteps).values({
    runId: run!.id, planStepId: null, ordinal: 0, kind: 'llm', label: `Loaded agent "${r.config.name}" (version ${r.version})`,
    input: { task: r.task, customAgentId: a.row.id, version: r.version, test: !!a.test }, output: { steps, droppedKnowledge: r.droppedKnowledge }, model: null, durationMs: 0,
  });
  return { runId: run!.id, steps, version: r.version, config: r.config, droppedKnowledge: r.droppedKnowledge };
}

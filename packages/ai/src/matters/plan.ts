import type { MatterAssigneeType, MatterPlanDraftDTO, MatterTemplateTaskDTO } from '@edura/shared';
import { loadSettings } from '../context.js';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { MOCK_PREFIX } from '../llm/mock.js';
import { modelFor } from '../routing.js';
import { SYSTEM_WORKFLOWS } from '../workflows.js';

export interface DraftMatterPlanInput {
  description: string;
  practiceArea?: string;
  /** For usage logging and the workspace's allowed model tiers. */
  workspaceId?: string;
  userId?: string;
  /** Workflow names agent tasks may use. Defaults to the system workflows. */
  workflowNames?: string[];
}

const MAX_PHASES = 12;
const MAX_TASKS_PER_PHASE = 25;
const ASSIGNEE_TYPES: MatterAssigneeType[] = ['user', 'agent', 'client'];

export const MATTER_PLAN_SYSTEM = `You are a senior legal project manager at a law firm. You turn a plain-language description of a legal matter into a practical matter plan: ordered phases, each with concrete tasks.

Rules:
- 3 to 6 phases, in the order the work happens. 2 to 6 tasks per phase. Task titles are short imperative phrases ("Review supply agreements for change of control").
- assigneeType is "user" for work a lawyer at the firm does, "client" for things the client must provide or decide (documents, instructions, sign-off), and "agent" for document-heavy analysis or first drafts an AI agent can do.
- An "agent" task may name one workflow from the allowed list in workflowName when one fits exactly; otherwise workflowName is null. Non-agent tasks always have workflowName null.
- Set reviewGate true for any deliverable that leaves the firm or that an agent drafts (a lawyer must approve it).
- dueOffsetDays is the number of days after the matter opens when the task should be done (null if timing is unknown).
- description is one or two sentences of instructions for whoever does the task.
- name is a short matter name (max 8 words). practiceArea is a short label (e.g. "M&A", "Litigation", "Commercial", "Regulatory", "Employment").
- summary is one short paragraph explaining how the plan is structured.
Never invent facts about the matter that are not in the description.`;

export function matterPlanJsonSchema(workflowNames: string[]): Record<string, unknown> {
  const workflowName = workflowNames.length
    ? { anyOf: [{ type: 'string', enum: workflowNames }, { type: 'null' }] }
    : { type: 'null' };
  return {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'practiceArea', 'summary', 'phases'],
    properties: {
      name: { type: 'string' },
      practiceArea: { type: 'string' },
      summary: { type: 'string' },
      phases: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'tasks'],
          properties: {
            title: { type: 'string' },
            tasks: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['title', 'description', 'assigneeType', 'workflowName', 'reviewGate', 'dueOffsetDays'],
                properties: {
                  title: { type: 'string' },
                  description: { type: 'string' },
                  assigneeType: { type: 'string', enum: ASSIGNEE_TYPES },
                  workflowName,
                  reviewGate: { type: 'boolean' },
                  dueOffsetDays: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
                },
              },
            },
          },
        },
      },
    },
  };
}

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/**
 * Validates and normalises a (model- or mock-produced) plan: drops empty phases/tasks, clamps sizes,
 * fixes assignee types, keeps workflow names only when allowed (matched case-insensitively), assigns ids.
 */
export function normalizeMatterPlan(raw: unknown, workflowNames: string[], fallback: { name: string; practiceArea: string }): MatterPlanDraftDTO {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const byLower = new Map(workflowNames.map((n) => [n.toLowerCase(), n]));
  const phasesIn = Array.isArray(obj.phases) ? obj.phases : [];
  const phases: MatterPlanDraftDTO['phases'] = [];
  let taskNo = 0;
  for (const p of phasesIn.slice(0, MAX_PHASES)) {
    const po = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
    const title = clean(po.title, 200);
    if (!title) continue;
    const tasks: MatterTemplateTaskDTO[] = [];
    for (const t of (Array.isArray(po.tasks) ? po.tasks : []).slice(0, MAX_TASKS_PER_PHASE)) {
      const to = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
      const tTitle = clean(to.title, 300);
      if (!tTitle) continue;
      const assigneeType: MatterAssigneeType = ASSIGNEE_TYPES.includes(to.assigneeType as MatterAssigneeType)
        ? (to.assigneeType as MatterAssigneeType) : 'user';
      const wf = typeof to.workflowName === 'string' ? byLower.get(to.workflowName.trim().toLowerCase()) : undefined;
      const offset = typeof to.dueOffsetDays === 'number' && Number.isFinite(to.dueOffsetDays)
        ? Math.min(3650, Math.max(0, Math.round(to.dueOffsetDays))) : undefined;
      const task: MatterTemplateTaskDTO = { id: `t${++taskNo}`, title: tTitle, assigneeType };
      const desc = clean(to.description, 4000);
      if (desc) task.description = desc;
      if (assigneeType === 'agent' && wf) task.workflowName = wf;
      if (to.reviewGate === true) task.reviewGate = true;
      if (offset !== undefined) task.dueOffsetDays = offset;
      tasks.push(task);
    }
    phases.push({ id: `p${phases.length + 1}`, title, tasks });
  }
  return {
    name: clean(obj.name, 200) || fallback.name,
    practiceArea: clean(obj.practiceArea, 120) || fallback.practiceArea,
    summary: clean(obj.summary, 2000),
    phases,
  };
}

// ───────────────────────── Deterministic mock plan ─────────────────────────

type Practice = 'M&A' | 'Litigation' | 'Regulatory' | 'Commercial' | 'Employment' | 'General';

/** Keyword heuristic for the practice area of a description. */
export function detectPracticeArea(text: string, hint?: string): Practice {
  const t = `${hint ?? ''} ${text}`.toLowerCase();
  const score = (words: string[]) => words.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0);
  const scores: Array<[Practice, number]> = [
    ['M&A', score(['acqui', 'merger', 'diligence', 'data room', 'spa', 'share purchase', 'target', 'm&a', 'buyer'])],
    ['Litigation', score(['litigation', 'lawsuit', 'complaint', 'dispute', 'claim', 'court', 'plaintiff', 'defendant', 'deposition', 'arbitration'])],
    ['Regulatory', score(['regulat', 'inquiry', 'investigation', 'subpoena', 'agency', 'sec ', 'ftc', 'fca', 'enforcement', 'civil investigative'])],
    ['Commercial', score(['contract', 'agreement', 'msa', 'nda', 'supplier', 'vendor', 'negotiat', 'saas', 'licen', 'lease'])],
    ['Employment', score(['employ', 'termination of employment', 'hr ', 'severance', 'discrimination', 'non-compete'])],
  ];
  scores.sort((a, b) => b[1] - a[1]);
  return scores[0]![1] > 0 ? scores[0]![0] : 'General';
}

/** Short matter name from the first sentence of the description. */
export function suggestMatterName(description: string): string {
  const first = description.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s|;|\n/)[0] ?? description;
  const words = first.replace(/[.!?]+$/, '').split(' ').filter(Boolean);
  const name = words.slice(0, 8).join(' ');
  return (name.charAt(0).toUpperCase() + name.slice(1)).slice(0, 80) || 'New matter';
}

/** Workflows the description clearly calls for (keyword → workflow name). */
function workflowHints(text: string, allowed: string[]): string[] {
  const t = text.toLowerCase();
  const rules: Array<[RegExp, string]> = [
    [/\bndas?\b|non-disclosure|confidentiality agreement/, 'NDA Review'],
    [/\bmsa\b|master services|services agreement/, 'MSA Issues List'],
    [/diligence|data room|target company/, 'Due Diligence Review Grid'],
    [/\blease/, 'Lease Abstract'],
    [/depos/, 'Deposition Outline'],
    [/regulat|rule ?making|guidance/, 'Regulatory Change Memo'],
    [/research|memo|case law|precedent/, 'Legal Research Memo'],
    [/client alert|alert clients/, 'Client Alert'],
    [/summar|contract/, 'Contract Summary'],
  ];
  const allowedLower = new Map(allowed.map((n) => [n.toLowerCase(), n]));
  const out: string[] = [];
  for (const [re, name] of rules) {
    const real = allowedLower.get(name.toLowerCase());
    if (re.test(t) && real && !out.includes(real)) out.push(real);
  }
  return out;
}

interface MockTask { title: string; description: string; assigneeType: MatterAssigneeType; workflowName: string | null; reviewGate: boolean; dueOffsetDays: number | null }

const PHASES: Record<Practice, Array<{ title: string; tasks: Array<Omit<MockTask, 'workflowName'> & { workflow?: string }> }>> = {
  'M&A': [
    { title: 'Kick-off and scoping', tasks: [
      { title: 'Agree diligence scope and materiality thresholds', description: 'Confirm with the client which areas and thresholds the review covers.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 2 },
      { title: 'Provide data room access and deal documents', description: 'Client to grant data room access and share the term sheet / LOI.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 3 },
    ] },
    { title: 'Due diligence', tasks: [
      { title: 'Run the due diligence review grid over the data room', description: 'Extract change of control, assignment, termination and other key terms.', assigneeType: 'agent', workflow: 'Due Diligence Review Grid', reviewGate: true, dueOffsetDays: 10 },
      { title: 'Review flagged material contracts', description: 'Check every red-flag contract surfaced by the grid.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 14 },
    ] },
    { title: 'Report and negotiation', tasks: [
      { title: 'Draft the red-flag due diligence report', description: 'Summarise material issues and recommended protections.', assigneeType: 'user', reviewGate: true, dueOffsetDays: 18 },
      { title: 'Client sign-off on key issues', description: 'Client confirms which issues to raise in negotiation.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 21 },
    ] },
  ],
  Litigation: [
    { title: 'Intake and preservation', tasks: [
      { title: 'Send litigation hold notice', description: 'Issue a preservation notice to custodians identified by the client.', assigneeType: 'user', reviewGate: true, dueOffsetDays: 1 },
      { title: 'Provide key documents and custodian list', description: 'Client to share the pleadings, correspondence and custodians.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 5 },
    ] },
    { title: 'Early case assessment', tasks: [
      { title: 'Research the governing law and key defences', description: 'Prepare a research memo on liability and available defences.', assigneeType: 'agent', workflow: 'Legal Research Memo', reviewGate: true, dueOffsetDays: 10 },
      { title: 'Assess exposure and litigation budget', description: 'Estimate the range of outcomes, costs and timeline.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 14 },
    ] },
    { title: 'Strategy', tasks: [
      { title: 'Deliver the early case assessment to the client', description: 'Recommend a strategy: settle, defend or pursue an early motion.', assigneeType: 'user', reviewGate: true, dueOffsetDays: 20 },
      { title: 'Client decision on strategy', description: 'Client confirms the strategy and settlement authority.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 25 },
    ] },
  ],
  Regulatory: [
    { title: 'Triage', tasks: [
      { title: 'Analyse the request and response deadlines', description: 'Map every request item, its deadline and any extension options.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 1 },
      { title: 'Identify custodians and data sources', description: 'Client to confirm who holds responsive documents.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 3 },
    ] },
    { title: 'Collection and review', tasks: [
      { title: 'Summarise the applicable regulatory framework', description: 'Memo on the rules the agency is investigating.', assigneeType: 'agent', workflow: 'Regulatory Change Memo', reviewGate: true, dueOffsetDays: 7 },
      { title: 'Review documents for responsiveness and privilege', description: 'First-level review with privilege log.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 14 },
    ] },
    { title: 'Response', tasks: [
      { title: 'Draft the written response', description: 'Narrative response to each request item.', assigneeType: 'user', reviewGate: true, dueOffsetDays: 20 },
      { title: 'Client approval of the submission', description: 'Client signs off on the final submission.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 24 },
    ] },
  ],
  Commercial: [
    { title: 'Intake', tasks: [
      { title: 'Confirm commercial priorities and fallback positions', description: 'Agree with the client what matters most in the deal.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 1 },
      { title: 'Share the counterparty draft', description: 'Client to upload the latest draft and any prior agreements.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 2 },
    ] },
    { title: 'Review', tasks: [
      { title: 'Prepare the issues list', description: 'Prioritised issues list against the client\'s positions.', assigneeType: 'agent', workflow: 'MSA Issues List', reviewGate: true, dueOffsetDays: 5 },
      { title: 'Mark up the draft', description: 'Redline the draft to reflect agreed positions.', assigneeType: 'user', reviewGate: true, dueOffsetDays: 7 },
    ] },
    { title: 'Negotiation and signature', tasks: [
      { title: 'Negotiate open points with the counterparty', description: 'Track concessions and remaining open issues.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 14 },
      { title: 'Client approval to sign', description: 'Client confirms the final form.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 18 },
    ] },
  ],
  Employment: [
    { title: 'Facts', tasks: [
      { title: 'Collect the employment file and policies', description: 'Client to provide the contract, handbook and relevant correspondence.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 2 },
      { title: 'Build a chronology of events', description: 'Chronology with document references.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 5 },
    ] },
    { title: 'Advice', tasks: [
      { title: 'Research the applicable employment law', description: 'Memo on the legal position and risks.', assigneeType: 'agent', workflow: 'Legal Research Memo', reviewGate: true, dueOffsetDays: 8 },
      { title: 'Advise the client on options', description: 'Written advice with recommended next steps.', assigneeType: 'user', reviewGate: true, dueOffsetDays: 12 },
    ] },
  ],
  General: [
    { title: 'Intake', tasks: [
      { title: 'Confirm scope, budget and staffing', description: 'Agree the engagement scope and who works on it.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 2 },
      { title: 'Provide background documents', description: 'Client to share the relevant documents.', assigneeType: 'client', reviewGate: false, dueOffsetDays: 3 },
    ] },
    { title: 'Analysis', tasks: [
      { title: 'Research the key legal questions', description: 'Memo answering the questions the client raised.', assigneeType: 'agent', workflow: 'Legal Research Memo', reviewGate: true, dueOffsetDays: 8 },
      { title: 'Review the analysis and form a view', description: 'Partner review of the research and position.', assigneeType: 'user', reviewGate: false, dueOffsetDays: 10 },
    ] },
    { title: 'Deliverable', tasks: [
      { title: 'Deliver advice to the client', description: 'Written advice with recommendations.', assigneeType: 'user', reviewGate: true, dueOffsetDays: 14 },
    ] },
  ],
};

/** Deterministic plan computed from the description (used as the mock reply). */
export function mockMatterPlan(description: string, practiceArea: string | undefined, workflowNames: string[]): {
  name: string; practiceArea: string; summary: string; phases: Array<{ title: string; tasks: MockTask[] }>;
} {
  const practice = detectPracticeArea(description, practiceArea);
  const allowed = new Map(workflowNames.map((n) => [n.toLowerCase(), n]));
  const pick = (name?: string) => (name ? allowed.get(name.toLowerCase()) ?? null : null);
  const phases = PHASES[practice].map((p) => ({
    title: p.title,
    tasks: p.tasks.map(({ workflow, ...t }) => ({ ...t, description: MOCK_PREFIX + t.description, workflowName: t.assigneeType === 'agent' ? pick(workflow) : null })),
  }));
  // Extra agent tasks for documents the description names explicitly.
  const used = new Set(phases.flatMap((p) => p.tasks.map((t) => t.workflowName)).filter(Boolean));
  const extra = workflowHints(description, workflowNames).filter((w) => !used.has(w)).slice(0, 2);
  if (extra.length) {
    const target = phases[Math.min(1, phases.length - 1)]!;
    for (const w of extra) {
      target.tasks.push({
        title: `Run "${w}"`, description: `${MOCK_PREFIX}The description mentions work suited to the ${w} workflow.`,
        assigneeType: 'agent', workflowName: w, reviewGate: true, dueOffsetDays: 7,
      });
    }
  }
  const snippet = description.replace(/\s+/g, ' ').trim().slice(0, 140);
  const taskCount = phases.reduce((n, p) => n + p.tasks.length, 0);
  return {
    name: suggestMatterName(description),
    practiceArea: practiceArea?.trim() || practice,
    summary: `${MOCK_PREFIX}A ${practice === 'General' ? 'general' : practice} plan with ${phases.length} phases and ${taskCount} tasks for: "${snippet}". Agent tasks draft first-pass work for lawyer review; client tasks collect what only the client can provide.`,
    phases,
  };
}

/**
 * Turns a plain-language matter description into phases and tasks (deep tier, structured output).
 * Used by "Draft with AI" when creating a matter or a template.
 */
export async function draftMatterPlan(input: DraftMatterPlanInput): Promise<MatterPlanDraftDTO> {
  const workflowNames = input.workflowNames?.length ? input.workflowNames : SYSTEM_WORKFLOWS.map((w) => w.name);
  const settings = input.workspaceId ? await loadSettings(input.workspaceId).catch(() => null) : null;
  const mock = mockMatterPlan(input.description, input.practiceArea, workflowNames);
  const res = await callLLM({
    task: 'matter', tier: 'deep', model: modelFor('deep', settings?.allowedModelTiers),
    system: MATTER_PLAN_SYSTEM,
    messages: [{
      role: 'user',
      content: `Allowed workflows for agent tasks:\n${workflowNames.map((n) => `- ${n}`).join('\n')}\n\n`
        + (input.practiceArea ? `Practice area: ${input.practiceArea}\n\n` : '')
        + `<matter_description>\n${input.description}\n</matter_description>`,
    }],
    maxTokens: 8000,
    jsonSchema: matterPlanJsonSchema(workflowNames),
    mock: { reply: mock },
  }, { workspaceId: input.workspaceId ?? null, userId: input.userId ?? null, feature: 'matter' });
  const parsed = extractJson(res.text);
  const fallback = { name: mock.name, practiceArea: mock.practiceArea };
  const plan = normalizeMatterPlan(parsed, workflowNames, fallback);
  if (!plan.phases.some((p) => p.tasks.length)) throw new Error('Could not draft a matter plan from that description. Try adding more detail.');
  return plan;
}

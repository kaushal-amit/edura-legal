import type { ModelTier, OutputKind, PlanStep, StreamEvent } from '@edura/shared';
import { MarkerStreamFilter, type CitationRegistry } from '../citations.js';
import type { ChatRequest, ChatResponse, ContentBlockParam, MessageParam, ToolDef, ToolResultBlockParam, ToolUse } from '../llm/types.js';

export interface ToolRunResult { content: string; summary: string; count?: number; isError?: boolean }

export interface LoopTool {
  def: ToolDef;
  label(input: Record<string, unknown>): string;
  run(input: Record<string, unknown>): Promise<ToolRunResult>;
}

export type AssistMode = 'auto' | 'answer' | 'draft' | 'plan';

export interface ProposedPlan { title: string; steps: { title: string; detail?: string; kind: string }[] }

export interface LoopArgs {
  tier: ModelTier;
  model: string;
  system: string;
  systemDynamic?: string;
  history: MessageParam[];
  tools: LoopTool[];
  registry: CitationRegistry;
  emit: (e: StreamEvent) => void;
  mode: AssistMode;
  call: (req: ChatRequest) => Promise<ChatResponse>;
  /** Called when the model proposes a plan; returns the created agent run. */
  onPlan?: (plan: ProposedPlan) => Promise<{ runId: string; steps: PlanStep[] }>;
  signal?: AbortSignal;
  maxRounds?: number;
  mock?: Record<string, unknown>;
}

export interface LoopResult {
  kind: OutputKind;
  content: string;
  draft: string | null;
  draftTitle: string | null;
  steps: { tool: string; label: string; summary?: string }[];
  usage: { inputTokens: number; outputTokens: number };
  model: string;
  agentRunId: string | null;
  plan: PlanStep[] | null;
}

export const START_DRAFT_TOOL: ToolDef = {
  name: 'start_draft',
  description: 'Call this before writing a long-form document (memo, letter, agreement, clause, email, client alert). After the call, your reply text is the full document in Markdown and opens in the draft editor.',
  input_schema: {
    type: 'object',
    properties: { title: { type: 'string', description: 'Document title, e.g. "Memo: Enforceability of the Non-Compete"' } },
    required: ['title'],
  },
};

export const PROPOSE_PLAN_TOOL: ToolDef = {
  name: 'propose_plan',
  description: 'Propose a supervised multi-step agent plan instead of answering directly. Use for substantial tasks (due diligence, multi-document analysis, research memos needing many searches). The user reviews and approves the plan.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      steps: {
        type: 'array',
        minItems: 3,
        maxItems: 5,
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            detail: { type: 'string' },
            kind: { type: 'string', enum: ['retrieve', 'analyze', 'grid', 'ask_user', 'draft'] },
          },
          required: ['title', 'kind'],
        },
      },
    },
    required: ['title', 'steps'],
  },
};

const BUDGET_NOTE = 'Tool budget exhausted. Do not call any more tools; write your final response now using the material above.';

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Turn aborted');
    err.name = 'AbortError';
    throw err;
  }
}

export function planToMarkdown(plan: ProposedPlan | { title?: string; steps: PlanStep[] }): string {
  return [
    `**Proposed plan${plan.title ? `: ${plan.title}` : ''}**`,
    '',
    ...plan.steps.map((s, i) => `${i + 1}. **${s.title}**${s.detail ? ` — ${s.detail}` : ''}`),
    '',
    'Review and edit the plan, then approve it to start the agent run.',
  ].join('\n');
}

/** Agentic tool-use loop for an Assist turn (no DB access; tools and persistence are injected). */
export async function runAssistLoop(a: LoopArgs): Promise<LoopResult> {
  const maxRounds = a.maxRounds ?? 8;
  const toolMap = new Map(a.tools.map((t) => [t.def.name, t]));
  const defs: ToolDef[] = a.tools.map((t) => t.def);
  if (a.mode === 'auto' || a.mode === 'draft') defs.push(START_DRAFT_TOOL);
  if (a.mode === 'auto' && a.onPlan) defs.push(PROPOSE_PLAN_TOOL);

  const messages: MessageParam[] = [...a.history];
  const steps: LoopResult['steps'] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };
  let model = a.model;
  let content = '';
  let draft: string | null = null;
  let draftTitle: string | null = null;
  let draftStarted = false;
  let toolRounds = 0;
  let overBudgetRounds = 0;

  for (;;) {
    abortIfNeeded(a.signal);
    const filter = new MarkerStreamFilter((n) => a.registry.has(n));
    let roundText = '';
    const target: 'content' | 'draft' = draftStarted ? 'draft' : 'content';
    let separatorSent = false;
    const onText = (delta: string) => {
      const clean = filter.push(delta);
      if (!clean) return;
      if (!separatorSent) {
        separatorSent = true;
        const prior = target === 'draft' ? draft ?? '' : content;
        if (prior.trim()) {
          roundText += '\n\n';
          if (target === 'content') a.emit({ type: 'text.delta', text: '\n\n' });
          else a.emit({ type: 'draft.delta', markdown: '\n\n' });
        }
      }
      roundText += clean;
      if (target === 'draft') a.emit({ type: 'draft.delta', markdown: clean });
      else a.emit({ type: 'text.delta', text: clean });
    };

    const res = await a.call({
      task: 'assist', tier: a.tier, model: a.model, system: a.system, systemDynamic: a.systemDynamic,
      messages, tools: defs, maxTokens: draftStarted ? 32_000 : 16_000, onText, signal: a.signal,
      mock: { ...a.mock, mode: a.mode },
    });
    const tail = filter.flush();
    if (tail) {
      roundText += tail;
      if (target === 'draft') a.emit({ type: 'draft.delta', markdown: tail });
      else a.emit({ type: 'text.delta', text: tail });
    }
    usage.inputTokens += res.usage.inputTokens;
    usage.outputTokens += res.usage.outputTokens;
    model = res.model;
    if (target === 'draft') draft = (draft ?? '') + roundText;
    else content += roundText;

    messages.push({ role: 'assistant', content: res.content.length ? res.content : [{ type: 'text', text: res.text || '…' }] });
    if (res.toolUses.length === 0) break;

    // ── Execute tool calls (in parallel), handling the output-control tools specially. ──
    const results: ToolResultBlockParam[] = [];
    const overBudget = toolRounds >= maxRounds;
    let planResult: { plan: ProposedPlan; created: { runId: string; steps: PlanStep[] } } | null = null;

    await Promise.all(res.toolUses.map(async (tu: ToolUse) => {
      if (tu.name === 'start_draft') {
        draftStarted = true;
        draftTitle = String(tu.input.title ?? 'Draft').slice(0, 200);
        draft = draft ?? '';
        a.emit({ type: 'output.kind', kind: 'draft', title: draftTitle });
        steps.push({ tool: 'start_draft', label: `Drafting "${draftTitle}"` });
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: 'Draft editor opened. Write the complete document now as your reply, in Markdown, with citation markers.' });
        return;
      }
      if (tu.name === 'propose_plan' && a.onPlan) {
        const plan: ProposedPlan = {
          title: String(tu.input.title ?? 'Plan'),
          steps: (Array.isArray(tu.input.steps) ? tu.input.steps : []).slice(0, 5).map((s: Record<string, unknown>) => ({
            title: String(s.title ?? 'Step'), detail: s.detail ? String(s.detail) : undefined, kind: String(s.kind ?? 'analyze'),
          })),
        };
        if (plan.steps.length === 0) {
          results.push({ type: 'tool_result', tool_use_id: tu.id, content: 'A plan needs at least one step.', is_error: true });
          return;
        }
        const created = await a.onPlan(plan);
        planResult = { plan, created };
        steps.push({ tool: 'propose_plan', label: `Proposed a ${plan.steps.length}-step plan` });
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: 'Plan submitted for approval.' });
        return;
      }
      const tool = toolMap.get(tu.name);
      const label = tool ? tool.label(tu.input) : tu.name;
      a.emit({ type: 'tool.call', id: tu.id, tool: tu.name, input: tu.input, label });
      let out: ToolRunResult;
      if (!tool) out = { content: `Unknown tool: ${tu.name}`, summary: 'Unknown tool', isError: true };
      else if (overBudget) out = { content: BUDGET_NOTE, summary: 'Skipped (tool budget exhausted)', isError: true };
      else {
        try { out = await tool.run(tu.input); } catch (err) {
          out = { content: `Tool failed: ${err instanceof Error ? err.message : String(err)}`, summary: 'Failed', isError: true };
        }
      }
      a.emit({ type: 'tool.result', id: tu.id, summary: out.summary, count: out.count });
      steps.push({ tool: tu.name, label, summary: out.summary });
      results.push({ type: 'tool_result', tool_use_id: tu.id, content: out.content, ...(out.isError ? { is_error: true } : {}) });
    }));

    if (planResult) {
      const { plan, created } = planResult as { plan: ProposedPlan; created: { runId: string; steps: PlanStep[] } };
      const md = planToMarkdown({ title: plan.title, steps: created.steps });
      a.emit({ type: 'output.kind', kind: 'plan', title: plan.title });
      a.emit({ type: 'plan.proposed', runId: created.runId, steps: created.steps });
      const sep = content.trim() ? '\n\n' : '';
      a.emit({ type: 'text.delta', text: sep + md });
      content += sep + md;
      return { kind: 'plan', content, draft: null, draftTitle: null, steps, usage, model, agentRunId: created.runId, plan: created.steps };
    }

    // Keep tool results in the order of the tool_use blocks.
    const order = new Map(res.toolUses.map((t, i) => [t.id, i]));
    results.sort((x, y) => (order.get(x.tool_use_id) ?? 0) - (order.get(y.tool_use_id) ?? 0));
    const userContent: ContentBlockParam[] = [...results];
    toolRounds++;
    if (overBudget) overBudgetRounds++;
    if (toolRounds >= maxRounds) userContent.push({ type: 'text', text: BUDGET_NOTE });
    messages.push({ role: 'user', content: userContent });
    if (overBudgetRounds >= 2) break; // model keeps ignoring the budget: stop with what we have
  }

  let kind: OutputKind = draftStarted ? 'draft' : 'answer';
  if (a.mode === 'draft' && !draftStarted && content.trim()) {
    // Draft was requested but the model answered inline: treat the answer as the draft.
    kind = 'draft';
    draft = content;
    const h = content.match(/^#\s+(.+)$/m);
    draftTitle = h ? h[1]!.trim() : 'Draft';
    content = `Draft: ${draftTitle}`;
    a.emit({ type: 'output.kind', kind: 'draft', title: draftTitle });
  }
  if (kind === 'draft' && !content.trim()) content = `I've prepared a draft: **${draftTitle ?? 'Draft'}**.`;
  if (kind === 'answer') a.emit({ type: 'output.kind', kind: 'answer' });
  return { kind, content: content.trim(), draft: draft?.trim() ?? null, draftTitle, steps, usage, model, agentRunId: null, plan: null };
}

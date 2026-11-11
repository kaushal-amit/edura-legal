import { agentRuns, agentSteps, and, asc, eq, files, getDb, inArray, or, workflows } from '@edura/db';
import { cancelKey, redisConnection } from '@edura/queue';
import {
  WorkflowDefinitionSchema,
  type AgentRunStatus, type GridColumnInput, type ModelTier, type PlanStep, type StreamEvent,
  type WorkflowDefinition, type WorkflowStep, type WorkspaceSettings,
} from '@edura/shared';
import { allowedSources, hasDocScope, searchDocuments, searchKnowledgeSource, type DocScope } from '../assist/tools.js';
import { buildCitations, CitationRegistry, formatCitable, MarkerStreamFilter, type CitableItem } from '../citations.js';
import { audit, loadSettings, memoryBlock } from '../context.js';
import { analyzeCell } from '../grid.js';
import { callLLM } from '../llm/index.js';
import type { TaskKind } from '../llm/types.js';
import { AGENT_DRAFT_SYSTEM, AGENT_WORKER_SYSTEM } from '../prompts.js';
import { modelFor } from '../routing.js';
import { verifyCitations } from '../verify.js';
import { generatePlan, workflowToPlan } from './plan.js';
import { ConnectorConfirmationPause, runConnectorToolLoop, type ConnectorLoopState } from '../connectors/agent-loop.js';
import { loadConnectorBindings, type ConnectorBinding } from '../connectors/tools.js';

export { generatePlan, workflowToPlan, createPlanRun, normalisePlanSteps } from './plan.js';

type Emit = (e: StreamEvent) => void;
type RunRow = typeof agentRuns.$inferSelect;
type StepRow = typeof agentSteps.$inferSelect;

interface StepOutcome {
  /** 'paused': waiting for a connector-call confirmation (not recorded; the step stays pending). */
  status: 'done' | 'error' | 'skipped' | 'paused';
  summary: string;
  text: string;
  citables: CitableItem[];
  model?: string | null;
}

const EVIDENCE_CHAR_BUDGET = 60_000;
const PRIOR_OUTPUT_CHARS = 6_000;

async function loadWorkflow(run: RunRow): Promise<WorkflowDefinition | null> {
  if (!run.workflowId) return null;
  const [wf] = await getDb().select({ definition: workflows.definition }).from(workflows).where(eq(workflows.id, run.workflowId));
  if (!wf) return null;
  const parsed = WorkflowDefinitionSchema.safeParse(wf.definition);
  return parsed.success ? parsed.data : null;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ───────────────────────── Planning ─────────────────────────

/** Produce the plan for a run (from the workflow definition or the deep-tier planner) and await approval. */
export async function planAgentRun(runId: string, emit: Emit): Promise<void> {
  const db = getDb();
  const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, runId));
  if (!run) throw new Error(`Agent run ${runId} not found`);
  const t0 = Date.now();
  try {
    emit({ type: 'agent.status', runId, status: 'planning' });
    const settings = await loadSettings(run.workspaceId);
    const def = await loadWorkflow(run);
    let steps: PlanStep[];
    let model: string | null = null;
    if (def) {
      steps = workflowToPlan(def, run.inputs ?? {});
    } else {
      const memory = await memoryBlock(run.workspaceId, run.userId, settings);
      const plan = await generatePlan({
        task: run.task, context: run.context, allowed: settings.allowedModelTiers, memory,
        usage: { workspaceId: run.workspaceId, userId: run.userId, feature: 'agent' },
      });
      steps = plan.steps;
      model = modelFor('deep', settings.allowedModelTiers);
    }
    await db.update(agentRuns).set({ plan: steps, status: 'awaiting_approval', error: null, updatedAt: new Date() }).where(eq(agentRuns.id, runId));
    await db.insert(agentSteps).values({
      runId, planStepId: null, ordinal: await nextOrdinal(runId), kind: 'llm', label: def ? 'Loaded workflow plan' : 'Planned task',
      input: { task: run.task }, output: { steps }, model, durationMs: Date.now() - t0,
    });
    emit({ type: 'plan.proposed', runId, steps });
    emit({ type: 'agent.status', runId, status: 'awaiting_approval' });
  } catch (err) {
    await db.update(agentRuns).set({ status: 'failed', error: errMsg(err).slice(0, 2000), updatedAt: new Date() }).where(eq(agentRuns.id, runId));
    emit({ type: 'error', message: errMsg(err) });
    emit({ type: 'agent.status', runId, status: 'failed' });
    throw err;
  }
}

async function nextOrdinal(runId: string): Promise<number> {
  const rows = await getDb().select({ ordinal: agentSteps.ordinal }).from(agentSteps).where(eq(agentSteps.runId, runId));
  return rows.reduce((m, r) => Math.max(m, r.ordinal), -1) + 1;
}

// ───────────────────────── Execution ─────────────────────────

/** Steps in the same group that are adjacent in the plan run in parallel (orchestrator-worker fan-out). */
function groupOf(kind: string): 'gather' | 'analyze' | 'barrier' {
  if (kind === 'retrieve' || kind === 'grid' || kind === 'input') return 'gather';
  if (kind === 'analyze') return 'analyze';
  return 'barrier';
}

async function isCancelled(runId: string): Promise<boolean> {
  try {
    const v = await Promise.race([
      redisConnection().get(cancelKey(runId)),
      new Promise<null>((r) => setTimeout(() => r(null), 1500)),
    ]);
    if (v) return true;
  } catch { /* redis unavailable: fall through to DB check */ }
  const [row] = await getDb().select({ status: agentRuns.status }).from(agentRuns).where(eq(agentRuns.id, runId));
  return row?.status === 'cancelled';
}

function fillTemplate(text: string, inputs: Record<string, string>): string {
  return text.replace(/\{\{\s*(?:inputs\.)?([\w-]+)\s*\}\}/g, (m, k: string) => inputs[k] ?? m);
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]!); }
  }));
  return out;
}

class RunExecutor {
  private db = getDb();
  private registry = new CitationRegistry();
  private outputs = new Map<string, StepOutcome>();
  private ordinal = 0;
  private planWrite: Promise<unknown> = Promise.resolve();
  private settings!: WorkspaceSettings;
  private def: WorkflowDefinition | null = null;
  private scope!: DocScope;
  private inputs: Record<string, string> = {};
  private guidance: string[] = [];
  private memory = '';
  private usage!: { workspaceId: string; userId: string; feature: string };
  /** Phase 2: allowed MCP connector tools (empty => Phase 1 behaviour, no tools offered). */
  private connectorBindings: ConnectorBinding[] = [];
  /** Phase 2: first confirmation question raised during this execution (pauses the run). */
  private pause: { questionId: string; question: string; options: string[] } | null = null;

  constructor(private run: RunRow, private plan: PlanStep[], private priorSteps: StepRow[], private emit: Emit) {}

  async init(): Promise<void> {
    const run = this.run;
    this.settings = await loadSettings(run.workspaceId);
    this.def = await loadWorkflow(run);
    this.inputs = { ...(run.inputs ?? {}) };
    this.memory = await memoryBlock(run.workspaceId, run.userId, this.settings);
    this.connectorBindings = await loadConnectorBindings(run.workspaceId);
    this.usage = { workspaceId: run.workspaceId, userId: run.userId, feature: run.workflowId ? 'workflow' : 'agent' };
    this.ordinal = this.priorSteps.reduce((m, s) => Math.max(m, s.ordinal), -1) + 1;
    let threadFileIds: string[] = [];
    if (run.threadId) {
      const rows = await this.db.select({ id: files.id }).from(files)
        .where(and(eq(files.threadId, run.threadId), eq(files.workspaceId, run.workspaceId), eq(files.status, 'ready')));
      threadFileIds = rows.map((r) => r.id);
    }
    this.scope = {
      workspaceId: run.workspaceId,
      projectIds: run.context.projectIds ?? [],
      fileIds: [...new Set([...(run.context.fileIds ?? []), ...threadFileIds])],
    };
    // Rebuild state from earlier steps (resume after a question / restart).
    for (const s of this.priorSteps) {
      const out = s.output as Partial<StepOutcome> & { answer?: string } | null;
      for (const c of out?.citables ?? []) this.registry.restore(c);
      // Phase 2: citables registered before a connector-confirmation pause.
      if (s.kind === 'question') for (const c of (s.input as { citables?: CitableItem[] } | null)?.citables ?? []) this.registry.restore(c);
      if (s.planStepId && (s.kind === 'worker') && out?.status) {
        this.outputs.set(s.planStepId, { status: out.status, summary: out.summary ?? '', text: out.text ?? '', citables: [] });
      }
    }
  }

  private defStep(id: string): WorkflowStep | undefined {
    return this.def?.steps.find((s) => s.id === id);
  }

  private setStepStatus(stepId: string, status: NonNullable<PlanStep['status']>, note?: string): Promise<unknown> {
    const st = this.plan.find((p) => p.id === stepId);
    if (st) st.status = status;
    this.emit({ type: 'plan.step', runId: this.run.id, stepId, status, note });
    const snapshot = this.plan.map((p) => ({ ...p }));
    this.planWrite = this.planWrite.then(() => this.db.update(agentRuns).set({ plan: snapshot, updatedAt: new Date() }).where(eq(agentRuns.id, this.run.id)));
    return this.planWrite;
  }

  private async setRunStatus(status: AgentRunStatus, extra: Partial<RunRow> = {}): Promise<void> {
    await this.planWrite;
    await this.db.update(agentRuns).set({ status, updatedAt: new Date(), ...extra }).where(eq(agentRuns.id, this.run.id));
    this.emit({ type: 'agent.status', runId: this.run.id, status });
  }

  private async recordStep(step: PlanStep, kind: string, input: unknown, output: unknown, model: string | null, durationMs: number): Promise<void> {
    await this.db.insert(agentSteps).values({
      runId: this.run.id, planStepId: step.id, ordinal: this.ordinal++, kind, label: step.title,
      input: input as object, output: output as object, model, durationMs,
    });
    await audit({
      workspaceId: this.run.workspaceId, userId: this.run.userId, action: 'agent.step', resourceType: 'agent_run', resourceId: this.run.id,
      metadata: { planStepId: step.id, kind, label: step.title, status: (output as { status?: string } | null)?.status ?? null },
    });
  }

  /** Answer to this step's question, if the user has replied. */
  private answerFor(stepId: string): string | null {
    const qid = `q-${stepId}`;
    const answers = this.priorSteps.filter((s) => s.kind === 'answer');
    for (const a of answers.slice().reverse()) {
      const blob = { ...(a.input as object ?? {}), ...(a.output as object ?? {}) } as { questionId?: string; answer?: string };
      if (blob.questionId === qid && blob.answer) return String(blob.answer);
    }
    // Fallback: latest answer recorded after this step's question.
    const q = this.priorSteps.filter((s) => s.kind === 'question' && s.planStepId === stepId).pop();
    if (q) {
      const a = answers.filter((x) => x.ordinal > q.ordinal).pop();
      if (a) {
        const blob = { ...(a.input as object ?? {}), ...(a.output as object ?? {}) } as { answer?: string };
        if (blob.answer) return String(blob.answer);
        if (typeof a.output === 'string') return a.output;
        return a.label;
      }
    }
    return null;
  }

  private evidenceBlock(): string {
    const items = this.registry.all();
    const parts: string[] = [];
    let used = 0;
    for (const it of items) {
      const block = formatCitable(it, 1500);
      if (used + block.length > EVIDENCE_CHAR_BUDGET) { parts.push(`(… ${items.length - parts.length} more passages omitted)`); break; }
      used += block.length; parts.push(block);
    }
    return parts.join('\n\n');
  }

  private priorOutputsBlock(excludeId?: string): string {
    const out: string[] = [];
    for (const p of this.plan) {
      if (p.id === excludeId) continue;
      const o = this.outputs.get(p.id);
      if (!o || o.status !== 'done' || !o.text.trim()) continue;
      out.push(`### ${p.title}\n${o.text.slice(0, PRIOR_OUTPUT_CHARS)}`);
    }
    return out.join('\n\n');
  }

  private contextPreamble(): string {
    const inputs = Object.entries(this.inputs).map(([k, v]) => `- ${k}: ${v}`).join('\n');
    return [
      `Task: ${this.run.task}`,
      inputs ? `User inputs:\n${inputs}` : null,
      this.guidance.length ? `Reviewer guidance:\n${this.guidance.map((g) => `- ${g}`).join('\n')}` : null,
    ].filter(Boolean).join('\n\n');
  }

  // ── Workers ──

  private async retrieve(step: PlanStep): Promise<StepOutcome> {
    const d = this.defStep(step.id);
    const query = fillTemplate(d?.type === 'retrieve' ? d.query : step.detail || step.title, this.inputs).slice(0, 500);
    const wanted = d?.type === 'retrieve' ? d.sources : this.run.context.sources ?? [];
    const sources = allowedSources({ sources: wanted }, this.settings);
    const found: CitableItem[] = [];
    if (hasDocScope(this.scope)) found.push(...await searchDocuments(this.scope, this.registry, query, { k: 10 }));
    const perSource = await Promise.all(sources.map((s) => searchKnowledgeSource(this.run.workspaceId, this.registry, s, query).catch(() => [])));
    perSource.forEach((r) => found.push(...r));
    if (!hasDocScope(this.scope) && !sources.length) {
      return { status: 'done', summary: 'No documents or sources in scope', text: 'No documents or knowledge sources were in scope for retrieval.', citables: [] };
    }
    const text = found.length
      ? `Retrieved for "${query}":\n${found.map((i) => `- ${i.label} [[c:${i.index}]]`).join('\n')}`
      : `No results for "${query}".`;
    return { status: 'done', summary: `${found.length} passages found`, text, citables: found };
  }

  private async stepPrompt(step: PlanStep, instructions: string): Promise<string> {
    if (this.registry.size === 0 && hasDocScope(this.scope)) {
      await searchDocuments(this.scope, this.registry, (step.detail || step.title).slice(0, 500), { k: 10 });
    }
    return [
      this.contextPreamble(),
      this.priorOutputsBlock(step.id) ? `Outputs of earlier steps:\n\n${this.priorOutputsBlock(step.id)}` : null,
      `Evidence (cite as [[c:N]]):\n\n${this.evidenceBlock() || '(no evidence retrieved)'}`,
      `Current step: ${step.title}\n${instructions}`,
    ].filter(Boolean).join('\n\n---\n\n');
  }

  private async llmStep(step: PlanStep, task: TaskKind, tier: ModelTier, instructions: string, onText?: (d: string) => void): Promise<StepOutcome> {
    const prompt = await this.stepPrompt(step, instructions);
    const filter = new MarkerStreamFilter((n) => this.registry.has(n));
    const model = modelFor(tier, this.settings.allowedModelTiers);
    const res = await callLLM({
      task, tier, model, system: task === 'agent_analyze' ? AGENT_WORKER_SYSTEM : AGENT_DRAFT_SYSTEM,
      systemDynamic: this.memory || undefined,
      messages: [{ role: 'user', content: prompt }],
      maxTokens: task === 'agent_analyze' ? 8000 : 32_000,
      onText: onText ? (d) => { const t = filter.push(d); if (t) onText(t); } : undefined,
      mock: { query: `${step.title}: ${step.detail ?? this.run.task}` },
    }, this.usage);
    if (onText) { const t = filter.flush(); if (t) onText(t); }
    const text = buildCitations(res.text, this.registry).text;
    return { status: 'done', summary: `${text.length} characters written`, text, citables: [], model: res.model };
  }

  private async analyze(step: PlanStep): Promise<StepOutcome> {
    const d = this.defStep(step.id);
    const tier: ModelTier = d?.type === 'llm' ? d.modelTier : 'standard';
    const instr = fillTemplate(d?.type === 'llm' ? d.prompt : step.detail || step.title, this.inputs);
    if (this.connectorBindings.length) return this.connectorAnalyze(step, tier, instr);
    return this.llmStep(step, 'agent_analyze', tier, instr);
  }

  // -- Phase 2: connector (MCP) tools in analyze steps, with per-call human confirmation --

  /** Latest connector-confirmation question stored for this step (if any) and its answer. */
  private savedConfirmation(stepId: string): { questionId: string; question: string; state: ConnectorLoopState; answer: string | null } | null {
    const q = this.priorSteps
      .filter((s) => s.kind === 'question' && s.planStepId === stepId && (s.input as { connector?: unknown } | null)?.connector)
      .sort((x, y) => x.ordinal - y.ordinal).pop();
    if (!q) return null;
    const out = { ...(q.output as { questionId: string; question: string }), connector: (q.input as { connector: ConnectorLoopState }).connector };
    const ans = this.priorSteps.filter((s) => s.kind === 'answer' && s.ordinal > q.ordinal)
      .map((s) => ({ ...(s.input as object ?? {}), ...(s.output as object ?? {}) } as { questionId?: string; answer?: string }))
      .filter((b) => b.questionId === out.questionId && typeof b.answer === 'string').pop();
    return { questionId: out.questionId, question: out.question, state: out.connector, answer: ans?.answer ?? null };
  }

  private async connectorAnalyze(step: PlanStep, tier: ModelTier, instructions: string): Promise<StepOutcome> {
    const model = modelFor(tier, this.settings.allowedModelTiers);
    const saved = this.savedConfirmation(step.id);
    const prompt = saved ? '' : await this.stepPrompt(step, `${instructions}\n\nConnector tools (mcp__...) are available: call them when this step needs data they provide, and cite their results.`);
    let n = this.priorSteps.filter((s) => s.kind === 'question' && s.planStepId === step.id).length;
    try {
      const r = await runConnectorToolLoop({
        bindings: this.connectorBindings,
        messages: [{ role: 'user', content: prompt }],
        resume: saved ?? undefined,
        nextQuestionId: () => `cf-${step.id}-${++n}`,
        ctx: { workspaceId: this.run.workspaceId, userId: this.run.userId, registry: this.registry, mode: 'agent', runId: this.run.id },
        call: (messages, tools) => callLLM({
          task: 'agent_analyze', tier, model, system: AGENT_WORKER_SYSTEM, systemDynamic: this.memory || undefined,
          messages, tools, maxTokens: 8000, mock: { query: `${step.title}: ${step.detail ?? this.run.task}` },
        }, this.usage),
        onCall: async ({ binding, status, summary }) => {
          this.emit({ type: 'status', label: `${binding.connectorName}: ${binding.tool} (${status})` });
          await this.db.insert(agentSteps).values({
            runId: this.run.id, planStepId: step.id, ordinal: this.ordinal++, kind: 'tool', label: `${binding.connectorName} · ${binding.tool}`,
            input: { connectorId: binding.connectorId, tool: binding.tool }, output: { status, summary },
          });
        },
      });
      const text = buildCitations(r.text, this.registry).text;
      return { status: 'done', summary: `${text.length} characters written`, text, citables: [], model: r.model };
    } catch (err) {
      if (!(err instanceof ConnectorConfirmationPause)) throw err;
      const pending = { questionId: err.pending.questionId, question: err.pending.question, options: err.pending.options };
      if (!err.existing) {
        await this.db.insert(agentSteps).values({
          runId: this.run.id, planStepId: step.id, ordinal: this.ordinal++, kind: 'question', label: `Confirm ${err.binding.connectorName} · ${err.binding.tool}`,
          // Loop state lives in `input` (not returned by the API); `output` is the visible question.
          input: { connectorId: err.binding.connectorId, tool: err.binding.tool, connector: err.state, citables: this.registry.all() },
          output: pending,
        });
      }
      this.pause ??= pending;
      return { status: 'paused', summary: 'Waiting for your confirmation', text: '', citables: [] };
    }
  }

  private async pauseForConfirmation(): Promise<void> {
    const pending = this.pause!;
    await this.setRunStatus('awaiting_input', { pendingQuestion: pending });
    this.emit({ type: 'agent.question', runId: this.run.id, ...pending });
  }

  private async draft(step: PlanStep, stream: boolean): Promise<StepOutcome> {
    const d = this.defStep(step.id);
    let instr = fillTemplate(d?.type === 'draft' ? d.prompt : step.detail || step.title, this.inputs);
    if (d?.type === 'draft' && d.template) instr += `\n\nFollow this template/structure:\n${d.template}`;
    return this.llmStep(step, 'agent_draft', 'deep', instr, stream ? (t) => this.emit({ type: 'text.delta', text: t }) : undefined);
  }

  private async scopeFileList(): Promise<{ id: string; name: string }[]> {
    const conds = [];
    if (this.scope.projectIds.length) conds.push(inArray(files.projectId, this.scope.projectIds));
    if (this.scope.fileIds.length) conds.push(inArray(files.id, this.scope.fileIds));
    if (!conds.length) return [];
    return this.db.select({ id: files.id, name: files.name }).from(files)
      .where(and(eq(files.workspaceId, this.run.workspaceId), eq(files.status, 'ready'), conds.length === 1 ? conds[0] : or(...conds)))
      .orderBy(asc(files.createdAt)).limit(25);
  }

  private async grid(step: PlanStep): Promise<StepOutcome> {
    const d = this.defStep(step.id);
    const columns: GridColumnInput[] = d?.type === 'grid' ? d.columns
      : (step.detail || step.title).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean).slice(0, 6)
        .map((t) => ({ title: t.slice(0, 60), prompt: `What does the document say about ${t}?`, type: 'text' as const }));
    const docs = await this.scopeFileList();
    if (!docs.length || !columns.length) return { status: 'skipped', summary: 'No documents in scope', text: '', citables: [] };
    const jobs = docs.flatMap((f) => columns.map((c) => ({ f, c })));
    const results = await mapLimit(jobs, 4, async ({ f, c }) => {
      try {
        return await analyzeCell({
          workspaceId: this.run.workspaceId, userId: this.run.userId, fileId: f.id, fileName: f.name, column: c,
          allowed: this.settings.allowedModelTiers, feature: this.usage.feature,
        });
      } catch { return null; }
    });
    const citables: CitableItem[] = [];
    const cell = (i: number) => {
      const r = results[i];
      if (!r) return 'error';
      const marks = r.citations.map((cit) => { const it = this.registry.addTarget(cit.target, cit.quote); citables.push(it); return `[[c:${it.index}]]`; }).join('');
      return `${(r.value ?? '—').replace(/\|/g, '/').replace(/\n/g, ' ')}${marks ? ' ' + marks : ''}`;
    };
    const header = `| Document | ${columns.map((c) => c.title).join(' | ')} |\n|${' --- |'.repeat(columns.length + 1)}`;
    const rows = docs.map((f, fi) => `| ${f.name.replace(/\|/g, '/')} | ${columns.map((_, ci) => cell(fi * columns.length + ci)).join(' | ')} |`);
    return { status: 'done', summary: `${docs.length} documents × ${columns.length} columns`, text: `${header}\n${rows.join('\n')}`, citables };
  }

  private async runWorker(step: PlanStep, streamDraft: boolean): Promise<StepOutcome> {
    const t0 = Date.now();
    await this.setStepStatus(step.id, 'running');
    let out: StepOutcome;
    try {
      switch (step.kind) {
        case 'retrieve': out = await this.retrieve(step); break;
        case 'grid': out = await this.grid(step); break;
        case 'draft': out = await this.draft(step, streamDraft); break;
        case 'input': {
          const v = this.inputs[step.id] ?? '';
          out = { status: 'done', summary: 'Input provided', text: v ? `${step.title}: ${v}` : '', citables: [] };
          break;
        }
        default: out = await this.analyze(step);
      }
    } catch (err) {
      out = { status: 'error', summary: errMsg(err).slice(0, 300), text: '', citables: [] };
    }
    if (out.status === 'paused') {
      await this.setStepStatus(step.id, 'running', out.summary);
      return out;
    }
    this.outputs.set(step.id, out);
    await this.recordStep(step, 'worker', { kind: step.kind, detail: step.detail ?? null },
      { status: out.status, summary: out.summary, text: out.text, citables: out.citables.length ? out.citables : this.registry.all() },
      out.model ?? null, Date.now() - t0);
    await this.setStepStatus(step.id, out.status, out.summary);
    return out;
  }

  /** Returns 'paused' | 'cancelled' | 'continue'. */
  private async handleQuestion(step: PlanStep): Promise<'paused' | 'cancelled' | 'continue'> {
    const d = this.defStep(step.id);
    const answer = this.answerFor(step.id);
    const isCheckpoint = step.kind === 'checkpoint' || d?.type === 'checkpoint';
    if (answer !== null) {
      if (isCheckpoint && /^\s*(stop|cancel|abort)\b/i.test(answer)) {
        await this.setStepStatus(step.id, 'done', 'Stopped by reviewer');
        return 'cancelled';
      }
      if (d?.type === 'input') this.inputs[step.id] = answer;
      else if (isCheckpoint) { if (!/^\s*(continue|ok|okay|approve|approved|yes|proceed)\W*$/i.test(answer)) this.guidance.push(answer); }
      else this.guidance.push(`${step.title}: ${answer}`);
      const out: StepOutcome = { status: 'done', summary: 'Answered', text: `${step.title}\nAnswer: ${answer}`, citables: [] };
      this.outputs.set(step.id, out);
      await this.recordStep(step, 'worker', { kind: step.kind }, { status: 'done', summary: out.summary, text: out.text, citables: [] }, null, 0);
      await this.setStepStatus(step.id, 'done', 'Answered');
      return 'continue';
    }
    const question = isCheckpoint
      ? `${d?.type === 'checkpoint' ? d.instructions : step.detail || step.title}\n\nReply "Continue" to proceed, or give instructions to adjust the remaining steps.`
      : d?.type === 'input' ? fillTemplate(d.prompt, this.inputs) : step.detail || step.title;
    const pending = { questionId: `q-${step.id}`, question, ...(isCheckpoint ? { options: ['Continue', 'Stop'] } : {}) };
    await this.setStepStatus(step.id, 'running', 'Waiting for your answer');
    await this.db.insert(agentSteps).values({
      runId: this.run.id, planStepId: step.id, ordinal: this.ordinal++, kind: 'question', label: step.title,
      input: null, output: pending,
    });
    await this.setRunStatus('awaiting_input', { pendingQuestion: pending });
    this.emit({ type: 'agent.question', runId: this.run.id, ...pending });
    return 'paused';
  }

  async execute(): Promise<void> {
    await this.setRunStatus('running', { pendingQuestion: null, error: null });
    const pending = () => this.plan.filter((p) => p.status !== 'done' && p.status !== 'skipped' && !(this.outputs.get(p.id)?.status === 'done'));
    // Index of the last draft step: it is streamed and becomes the deliverable.
    const lastDraftId = [...this.plan].reverse().find((p) => p.kind === 'draft')?.id;

    let i = 0;
    while (i < this.plan.length) {
      if (await isCancelled(this.run.id)) {
        await this.setRunStatus('cancelled');
        return;
      }
      const step = this.plan[i]!;
      if (!pending().includes(step)) { i++; continue; }
      const group = groupOf(step.kind);
      if (group === 'barrier') {
        if (step.kind === 'ask_user' || step.kind === 'checkpoint') {
          const r = await this.handleQuestion(step);
          if (r === 'paused') return;
          if (r === 'cancelled') { await this.setRunStatus('cancelled'); return; }
        } else {
          await this.runWorker(step, step.id === lastDraftId);
          if (this.pause) { await this.pauseForConfirmation(); return; }
        }
        i++;
        continue;
      }
      // Fan out the adjacent steps of the same group in parallel.
      const wave: PlanStep[] = [];
      let j = i;
      while (j < this.plan.length && groupOf(this.plan[j]!.kind) === group) {
        if (pending().includes(this.plan[j]!)) wave.push(this.plan[j]!);
        j++;
      }
      this.emit({ type: 'status', label: wave.length > 1 ? `Running ${wave.length} steps in parallel` : wave[0]!.title });
      await mapLimit(wave, 4, (s) => this.runWorker(s, false));
      if (this.pause) { await this.pauseForConfirmation(); return; }
      i = j;
    }

    if (await isCancelled(this.run.id)) { await this.setRunStatus('cancelled'); return; }
    await this.finish(lastDraftId);
  }

  private async finish(lastDraftId: string | undefined): Promise<void> {
    const outs = this.plan.map((p) => this.outputs.get(p.id)).filter(Boolean) as StepOutcome[];
    if (outs.length && outs.every((o) => o.status === 'error')) {
      await this.setRunStatus('failed', { error: 'All steps failed: ' + outs.map((o) => o.summary).join('; ').slice(0, 1500) });
      return;
    }
    let output: string;
    const draftOut = lastDraftId ? this.outputs.get(lastDraftId) : undefined;
    if (draftOut?.status === 'done' && draftOut.text.trim()) {
      output = draftOut.text;
    } else {
      this.emit({ type: 'status', label: 'Writing the final deliverable' });
      const synth: PlanStep = { id: 'final', title: 'Final deliverable', kind: 'draft', detail: 'Synthesise the step outputs into the final deliverable for the task.' };
      const t0 = Date.now();
      const r = await this.llmStep(synth, 'agent_final', 'deep', synth.detail!, (t) => this.emit({ type: 'text.delta', text: t }));
      await this.db.insert(agentSteps).values({
        runId: this.run.id, planStepId: null, ordinal: this.ordinal++, kind: 'llm', label: 'Final deliverable',
        input: null, output: { status: r.status, summary: r.summary }, model: r.model ?? null, durationMs: Date.now() - t0,
      });
      output = r.text;
    }
    const build = buildCitations(output, this.registry);
    let citations = build.citations;
    if (citations.length) {
      this.emit({ type: 'status', label: 'Verifying citations' });
      citations = await verifyCitations(build, this.registry, { allowed: this.settings.allowedModelTiers, usage: this.usage });
      for (const c of citations) this.emit({ type: 'citation', citation: c });
    }
    await this.setRunStatus('completed', { output: build.text, outputCitations: citations });
    await audit({
      workspaceId: this.run.workspaceId, userId: this.run.userId, action: 'agent.complete', resourceType: 'agent_run', resourceId: this.run.id,
      metadata: { steps: this.plan.length, citations: citations.length },
    });
  }
}

/**
 * Execute (or resume) an approved run: parallel fan-out of adjacent independent steps, pauses on
 * ask_user / checkpoint steps (awaiting_input + pendingQuestion), honours cancellation between steps,
 * writes agent_steps + audit events, and synthesises a cited deliverable into agent_runs.output.
 */
export async function executeAgentRun(runId: string, emit: Emit): Promise<void> {
  const db = getDb();
  const [run] = await db.select().from(agentRuns).where(eq(agentRuns.id, runId));
  if (!run) throw new Error(`Agent run ${runId} not found`);
  if (run.status === 'cancelled' || run.status === 'completed') {
    emit({ type: 'agent.status', runId, status: run.status });
    return;
  }
  const prior = await db.select().from(agentSteps).where(eq(agentSteps.runId, runId)).orderBy(asc(agentSteps.ordinal));
  let plan = (run.plan ?? []).map((p) => ({ ...p }));
  if (!plan.length) {
    const def = await loadWorkflow(run);
    plan = def ? workflowToPlan(def, run.inputs ?? {}) : [];
  }
  if (!plan.length) {
    await db.update(agentRuns).set({ status: 'failed', error: 'Run has no plan', updatedAt: new Date() }).where(eq(agentRuns.id, runId));
    emit({ type: 'agent.status', runId, status: 'failed' });
    return;
  }
  const exec = new RunExecutor(run, plan, prior, emit);
  try {
    await exec.init();
    await exec.execute();
  } catch (err) {
    console.error('[ai] executeAgentRun failed:', err);
    await db.update(agentRuns).set({ status: 'failed', error: errMsg(err).slice(0, 2000), updatedAt: new Date() }).where(eq(agentRuns.id, runId));
    emit({ type: 'error', message: errMsg(err) });
    emit({ type: 'agent.status', runId, status: 'failed' });
  }
}


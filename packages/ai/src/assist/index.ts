import { and, asc, eq, files, getDb, inArray, messages, or, threads, isNull } from '@edura/db';
import type { AssistTurnOptions, Citation, KnowledgeSourceId, QueryContext, SendMessageInput, StreamEvent } from '@edura/shared';
import { createPlanRun, generatePlan } from '../agents/plan.js';
import { startMentionedAgentRun } from '../agent-builder/assist.js';
import { buildCitations, CitationRegistry, stripMarkers } from '../citations.js';
import { answerLanguageBlock, loadSettings, memoryBlock } from '../context.js';
import { organisationContextBlock } from '../context-p8.js'; // Phase 8 - H
import { callLLM, PolicyBlockedError, UsageLimitError } from '../llm/index.js';
import type { MessageParam } from '../llm/types.js';
import { ASSIST_SYSTEM } from '../prompts.js';
import { modelFor, resolveTier } from '../routing.js';
import { verifyCitations } from '../verify.js';
import { redactWithWorkspacePolicy } from '../security/filter.js';
import { planToMarkdown, runAssistLoop, type LoopResult } from './loop.js';
import { allowedSources, makeAssistTools, makeConnectorAssistTools, type DocScope } from './tools.js';
import { unreachableSources } from './source-health-p8.js'; // Phase 8 — S
import { assistTurnExtras } from '../assist-p8/turn.js'; // Phase 8 — G
// Phase 7 — A: writing styles, model picker, saved source filters, help guide (each behind its feature gate).
import { isAssistFeatureOn } from '../assist-p7/features.js';
import { runHelpTurn } from '../assist-p7/help.js';
import { withResolvedAttribution } from '../cost-attribution-p8.js'; // Phase 8 — M
import { describeParty, partySystemLines, resolveContextParty } from '../party-p14.js'; // Phase 14 — P1
import {
  loadAssistSettings, loadWritingStyle, resolveAssistModel, resolveSourceFilters, writingStyleBlock,
} from '../assist-p7/settings.js';

const HISTORY_LIMIT = 20;

function isAbort(err: unknown, signal?: AbortSignal): boolean {
  return !!signal?.aborted || (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message)));
}

/** Previous turns as plain messages (markers stripped: citations are per-turn). */
async function loadHistory(threadId: string, excludeId: string, userMessageId: string, fallbackContent: string): Promise<MessageParam[]> {
  const rows = await getDb().select().from(messages).where(eq(messages.threadId, threadId)).orderBy(asc(messages.createdAt));
  const relevant = rows.filter((r) => r.id !== excludeId && (r.content.trim() || r.draft));
  const recent = relevant.slice(-HISTORY_LIMIT);
  const out: MessageParam[] = [];
  for (const r of recent) {
    let text = stripMarkers(r.content);
    if (r.role === 'assistant' && r.draft) text += `\n\n[Draft "${r.draftTitle ?? 'Draft'}"]\n${stripMarkers(r.draft).slice(0, 20_000)}`;
    if (!text.trim()) continue;
    const last = out[out.length - 1];
    if (last && last.role === r.role) last.content = `${last.content as string}\n\n${text}`;
    else out.push({ role: r.role, content: text });
  }
  if (!recent.some((r) => r.id === userMessageId)) {
    const last = out[out.length - 1];
    if (last?.role === 'user') last.content = `${last.content as string}\n\n${fallbackContent}`;
    else out.push({ role: 'user', content: fallbackContent });
  }
  while (out.length && out[0]!.role !== 'user') out.shift();
  return out;
}

async function scopeFiles(scope: DocScope): Promise<{ id: string; name: string; summary: string | null; docType: string | null }[]> {
  const conds = [];
  if (scope.projectIds.length) conds.push(inArray(files.projectId, scope.projectIds));
  if (scope.fileIds.length) conds.push(inArray(files.id, scope.fileIds));
  if (!conds.length) return [];
  return getDb().select({ id: files.id, name: files.name, summary: files.summary, docType: files.docType }).from(files)
    .where(and(eq(files.workspaceId, scope.workspaceId), eq(files.status, 'ready'), isNull(files.deletedAt), conds.length === 1 ? conds[0] : or(...conds)))
    .limit(60);
}

function dynamicSystem(a: {
  mode: SendMessageInput['mode']; docs: { id: string; name: string; summary: string | null; docType: string | null }[];
  moreDocs: boolean; sources: string[]; requestedSources: string[]; memory: string;
  /** Phase 8 — S (Q7): requested sources skipped because their reachability check failed. */
  unreachable?: { id: string; name: string; issue: string }[];
}): string {
  const lines: string[] = [`Today's date: ${new Date().toISOString().slice(0, 10)}.`];
  if (a.docs.length) {
    lines.push('Documents in scope (use search_documents / read_file):');
    for (const d of a.docs) lines.push(`- ${d.name} (fileId: ${d.id})${d.docType ? ` — ${d.docType}` : ''}${d.summary ? `: ${d.summary.slice(0, 200)}` : ''}`);
    if (a.moreDocs) lines.push('- … more documents are in scope; use search_documents to find them.');
  } else {
    lines.push('No documents are in scope for this turn.');
  }
  lines.push(a.sources.length ? `Public sources available via search_source: ${a.sources.join(', ')}.` : 'No public knowledge sources are enabled for this turn.');
  for (const u of a.unreachable ?? []) {
    lines.push(`The source ${u.name} was requested but skipped because it is unavailable right now: ${u.issue} Tell the user that ${u.name} could not be searched and why, near the start of the answer.`);
  }
  const skipped = a.requestedSources.filter((s) => !a.sources.includes(s) && !(a.unreachable ?? []).some((u) => u.id === s));
  if (skipped.length) lines.push(`Requested but unavailable sources (disabled or not configured): ${skipped.join(', ')}. Mention this if it limits the answer.`);
  if (!a.docs.length && !a.sources.length) {
    lines.push('With no documents or sources, answer from general legal knowledge only, label it clearly as unsourced general information, and suggest which documents or sources would allow a cited answer. Do not use citation markers.');
  }
  if (a.mode === 'answer') lines.push('Output mode: ANSWER. Reply in the thread; do not call start_draft.');
  if (a.mode === 'draft') lines.push('Output mode: DRAFT. After researching, call start_draft and write the complete document.');
  if (a.memory) lines.push('', a.memory);
  return lines.join('\n');
}

/**
 * One Assist turn: agentic retrieval loop (search_documents, search_source, read_file, start_draft, propose_plan),
 * streamed as StreamEvents, then citation post-processing + verification and persistence of the assistant message.
 */
export async function runAssistTurn(args: Parameters<typeof runAssistTurnInner>[0]): Promise<{ messageId: string }> {
  // Phase 8 — M: usage in this turn is attributed to the thread's matter / client-matter.
  return withResolvedAttribution({ workspaceId: args.workspaceId, threadId: args.threadId, projectIds: args.input.context?.projectIds }, () => runAssistTurnInner(args));
}

async function runAssistTurnInner(args: {
  workspaceId: string; userId: string; threadId: string; userMessageId: string;
  /** Phase 7: `assist` carries the turn options (writing style, model, source filters, help mode). */
  input: SendMessageInput & { assist?: AssistTurnOptions };
  emit: (e: StreamEvent) => void; signal?: AbortSignal;
  /** Phase 8 — S: the surface can show a connector confirm card (web threads). Otherwise confirm-required tools are refused. */
  confirmConnectorCalls?: boolean;
}): Promise<{ messageId: string }> {
  const { workspaceId, userId, threadId, input, emit, signal } = args;
  const db = getDb();
  const settings = await loadSettings(workspaceId);
  const allowed = settings.allowedModelTiers;
  const opts: AssistTurnOptions = input.assist ?? {};
  const gate = (k: Parameters<typeof isAssistFeatureOn>[0]) => isAssistFeatureOn(k, workspaceId, userId).catch(() => true);
  // A5: a specific model chosen in the picker (validated against the workspace's allowed tiers and models).
  const picked = opts.model && opts.model !== 'auto' && await gate('model_picker')
    ? resolveAssistModel(opts.model, settings, await loadAssistSettings(workspaceId))
    : null;
  const tier = picked?.tier ?? resolveTier(input.modelTier ?? 'standard', allowed);
  const model = picked?.model ?? modelFor(tier, allowed);
  const context: QueryContext = {
    sources: input.context?.sources ?? [], projectIds: input.context?.projectIds ?? [], fileIds: input.context?.fileIds ?? [],
    ...(input.context?.gridIds?.length ? { gridIds: input.context.gridIds } : {}), // Phase 8 — G
  };
  const mode = input.mode ?? 'auto';

  const [placeholder] = await db.insert(messages).values({
    threadId, role: 'assistant', content: '', context, model,
  }).returning({ id: messages.id });
  const messageId = placeholder!.id;
  emit({ type: 'message.start', messageId, model });

  const usageCtx = { workspaceId, userId, feature: 'assist' };
  let partial: Pick<LoopResult, 'content' | 'steps'> = { content: '', steps: [] };
  try {
    const threadFileRows = await db.select({ id: files.id }).from(files)
      .where(and(eq(files.threadId, threadId), eq(files.workspaceId, workspaceId), eq(files.status, 'ready'), isNull(files.deletedAt)));
    const scope: DocScope = {
      workspaceId,
      projectIds: context.projectIds,
      fileIds: [...new Set([...context.fileIds, ...threadFileRows.map((f) => f.id)])],
    };
    let sources = allowedSources(context, settings);
    if (sources.includes('web') && !(await gate('web_search'))) sources = sources.filter((s) => s !== 'web');
    // Phase 8 — S (Q7): sources failing their reachability check are skipped, and the answer says why.
    const unreachable = await unreachableSources(sources);
    if (unreachable.length) {
      sources = sources.filter((s) => !unreachable.some((u) => u.id === s));
      for (const u of unreachable) emit({ type: 'status', label: `Skipped ${u.name}: ${u.issue}` });
    }
    const registry = new CitationRegistry();
    const language = await answerLanguageBlock(userId, settings);
    // A4: the chosen writing style is applied to drafting. A3: saved source filters (explicit choice or default).
    const style = opts.styleId && await gate('writing_styles') ? await loadWritingStyle(workspaceId, userId, opts.styleId) : null;
    const filters = sources.length && await gate('source_filters')
      ? await resolveSourceFilters(workspaceId, userId, sources as KnowledgeSourceId[], opts.sourceFilters ?? {})
      : undefined;
    // Phase 8 - H: organisation context appended next to memory.
    const memory = [await memoryBlock(workspaceId, userId, settings), await organisationContextBlock(workspaceId, userId), language, writingStyleBlock(style)].filter(Boolean).join('\n\n');
    const history = await loadHistory(threadId, messageId, args.userMessageId, input.content);

    let result: LoopResult;
    const helpMode = opts.help === true && await gate('help');
    // Phase 4: "@handle" of a custom agent the user can run starts that agent with this thread's context.
    const mentioned = helpMode ? null : await startMentionedAgentRun({ workspaceId, userId, threadId, content: input.content, context })
      .catch((err) => { console.warn('[ai] custom agent mention failed:', err instanceof Error ? err.message : err); return null; });
    if (helpMode) {
      // A8: "Ask how to use Edura" — answered only from the in-app help articles, with citations to them.
      emit({ type: 'status', label: 'Checking the help guide' });
      const help = await runHelpTurn({ workspaceId, userId, question: input.content, history, registry, emit, tier, model, signal });
      result = { kind: 'answer', content: help.content, draft: null, draftTitle: null, steps: help.steps, usage: help.usage, model: help.model, agentRunId: null, plan: null };
      partial = result;
    } else if (mentioned) {
      emit({ type: 'status', label: `Starting @${mentioned.handle}` });
      emit({ type: 'output.kind', kind: 'plan', title: mentioned.title });
      emit({ type: 'plan.proposed', runId: mentioned.runId, steps: mentioned.steps });
      emit({ type: 'text.delta', text: mentioned.markdown });
      result = { kind: 'plan', content: mentioned.markdown, draft: null, draftTitle: null, steps: [{ tool: 'custom_agent', label: `Started custom agent @${mentioned.handle}` }], usage: { inputTokens: 0, outputTokens: 0 }, model: modelFor('deep', allowed), agentRunId: mentioned.runId, plan: mentioned.steps };
    } else if (mode === 'plan') {
      emit({ type: 'status', label: 'Planning the task' });
      const plan = await generatePlan({ task: input.content, context, allowed, usage: { ...usageCtx, feature: 'agent' }, signal, memory });
      const created = await createPlanRun({ workspaceId, userId, threadId, task: input.content, context, steps: plan.steps });
      const md = planToMarkdown({ title: plan.title, steps: created.steps });
      emit({ type: 'output.kind', kind: 'plan', title: plan.title });
      emit({ type: 'plan.proposed', runId: created.runId, steps: created.steps });
      emit({ type: 'text.delta', text: md });
      result = { kind: 'plan', content: md, draft: null, draftTitle: null, steps: [{ tool: 'propose_plan', label: `Proposed a ${created.steps.length}-step plan` }], usage: { inputTokens: 0, outputTokens: 0 }, model: modelFor('deep', allowed), agentRunId: created.runId, plan: created.steps };
    } else {
      emit({ type: 'status', label: 'Thinking' });
      const docs = await scopeFiles(scope);
      // Phase 8 — G: review tables (search_grid), agentic DMS search, web domain preferences.
      const p8g = await assistTurnExtras({ workspaceId, userId, threadId, gridIds: context.gridIds ?? [], sources: sources as KnowledgeSourceId[], registry, filters });
      // Phase 14 — P1: inside a matter or about a contract, the answer takes our side (or says it is neutral).
      const party = await resolveContextParty({ workspaceId, threadId, context: { ...context, fileIds: scope.fileIds } })
        .catch(() => ({ actingFor: null, contractId: null, matterId: null }));
      result = await runAssistLoop({
        tier, model, system: ASSIST_SYSTEM,
        systemDynamic: [dynamicSystem({ mode, docs, moreDocs: docs.length >= 60, sources, requestedSources: context.sources, memory, unreachable }), p8g.system, partySystemLines(party)].filter(Boolean).join('\n'),
        history,
        tools: [
          ...makeAssistTools({ scope, sources, registry, filters, domainPrefs: p8g.domainPrefs }),
          ...p8g.tools,
          ...await makeConnectorAssistTools({ workspaceId, userId, registry, ...(args.confirmConnectorCalls ? { emit, signal } : {}) }),
        ],
        registry, emit, mode, signal,
        call: (req) => callLLM(req, usageCtx),
        onPlan: async (plan) => {
          const steps = plan.steps.map((s, i) => ({ id: `s${i + 1}`, title: s.title, detail: s.detail, kind: s.kind, status: 'pending' as const }));
          return createPlanRun({ workspaceId, userId, threadId, task: input.content, context, steps });
        },
        mock: { query: input.content, sources },
      });
      result.steps.unshift(...p8g.steps); // Phase 8 — G
      if (party.actingFor) result.steps.unshift({ tool: 'acting_for', label: `Acting for ${describeParty(party.actingFor)}` });
      else if (party.contractId || party.matterId) result.steps.unshift({ tool: 'acting_for', label: 'Party we act for not recorded: answered neutrally' });
      partial = result;
    }

    // Phase 7: show the applied writing style and source filters in the "Work" disclosure.
    if (style && !helpMode) result.steps.unshift({ tool: 'writing_style', label: `Applied writing style "${style.name}"` });
    for (const [s, f] of filters ?? []) if (!helpMode) result.steps.unshift({ tool: 'source_filter', label: `Filter "${f.name}" applied to ${s}` });
    // Phase 8 — S (Q7): say which sources were skipped and why.
    for (const u of unreachable) result.steps.unshift({ tool: 'source_unavailable', label: `Skipped ${u.name}: ${u.issue}` });

    // ── Citations: anchor check + quote extraction, then fast-tier verification. ──
    let citations: Citation[] = [];
    const combined = [result.content, result.draft ?? ''].join('\n\n');
    const build = buildCitations(combined, registry);
    if (build.citations.length) {
      emit({ type: 'status', label: 'Verifying citations' });
      citations = await verifyCitations(build, registry, { allowed, usage: usageCtx, signal });
      for (const c of citations) emit({ type: 'citation', citation: c });
    }
    const content = buildCitations(result.content, registry).text;
    const draft = result.draft != null ? buildCitations(result.draft, registry).text : null;

    await db.update(messages).set({
      content, outputKind: result.kind, draft, draftTitle: result.draftTitle, citations, steps: result.steps,
      model: result.model, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens,
      agentRunId: result.agentRunId,
    }).where(eq(messages.id, messageId));
    await db.update(threads).set({ updatedAt: new Date(), context }).where(eq(threads.id, threadId));
    emit({ type: 'message.done', messageId, usage: result.usage });
  } catch (err) {
    const aborted = isAbort(err, signal);
    // Policy and limit refusals are expected outcomes: keep their plain-English reason on the saved reply.
    const policy = err instanceof PolicyBlockedError || err instanceof UsageLimitError;
    // A prompt the data-loss policy blocked must not stay in the thread history either: store it redacted.
    if (err instanceof PolicyBlockedError) {
      const [own] = await db.select({ content: messages.content }).from(messages).where(eq(messages.id, args.userMessageId)).catch(() => []);
      if (own) {
        const redacted = await redactWithWorkspacePolicy(workspaceId, own.content).catch(() => null);
        if (redacted != null && redacted !== own.content) {
          await db.update(messages).set({ content: redacted }).where(eq(messages.id, args.userMessageId)).catch(() => undefined);
        }
      }
    }
    const note = aborted ? '\n\n_(Response stopped.)_'
      : policy ? `\n\n_(${(err as Error).message})_`
        : '\n\n_(An error occurred while generating this response.)_';
    await db.update(messages).set({
      content: stripMarkers(partial.content) + note, outputKind: 'answer', steps: partial.steps,
    }).where(eq(messages.id, messageId)).catch(() => undefined);
    if (!aborted) {
      if (!policy) console.error('[ai] runAssistTurn failed:', err);
      emit({ type: 'error', message: err instanceof Error ? err.message : 'Assistant error' });
    }
    emit({ type: 'message.done', messageId });
  }
  return { messageId };
}

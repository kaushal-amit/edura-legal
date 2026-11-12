// Phase 3 — Word and Outlook add-ins: AI functions (edit suggestions, email summary, grounded reply drafts).
// Pure helpers live in ../addin/heuristics.ts and are re-exported here under Addin-prefixed names.
import { getFileText, hybridSearch } from '@edura/retrieval';
import {
  ADDIN_EMAIL_MAX_CHARS,
  type AddinDraftReplyDTO, type AddinEditScope, type AddinEmailInput, type AddinEmailSummaryDTO, type AddinSuggestionsDTO,
  type ModelTier,
} from '@edura/shared';
import { buildCitations, CitationRegistry, formatCitable } from '../citations.js';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { verifyCitations } from '../verify.js';
import {
  addinTextWindows, emailMainText, mockAddinEmailSummary, mockAddinReply, mockAddinSuggestions, removeMarkers,
  repairAddinCitationQuotes, untrustedBlock, validateAddinSuggestions, type RawAddinSuggestion,
} from '../addin/heuristics.js';
import type { AddinExtra } from '../addin-p8/context.js';
import {
  ADDIN_REPLY_SYSTEM, ADDIN_SUGGEST_SCHEMA, ADDIN_SUGGEST_SYSTEM, ADDIN_SUMMARY_SCHEMA, ADDIN_SUMMARY_SYSTEM,
} from '../addin/prompts.js';

export {
  validateAddinSuggestions, addinTextWindows, addinSentences, mockAddinSuggestions, mockAddinEmailSummary, mockAddinReply,
  repairAddinCitationQuotes, removeMarkers as removeAddinCitationMarkers, untrustedBlock as addinUntrustedBlock,
  occurrencesOf as addinOccurrencesOf, plainEnglishRewrite as addinPlainEnglishRewrite, emailMainText as addinEmailMainText,
  ADDIN_MAX_SUGGESTIONS,
} from '../addin/heuristics.js';
export type { RawAddinSuggestion, AddinPlaybookRuleLike } from '../addin/heuristics.js';
export { ADDIN_SUGGEST_SCHEMA, ADDIN_SUMMARY_SCHEMA } from '../addin/prompts.js';

const FEATURE = 'addin';
/** Characters per suggestion window (about 15k tokens, well under the 60k input budget). */
export const ADDIN_WINDOW_CHARS = 60_000;
const PARALLEL = 4;

interface AddinCtx { workspaceId: string; userId: string | null; allowedModelTiers?: ModelTier[]; signal?: AbortSignal }
const usage = (c: AddinCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, feature: FEATURE });

export interface AddinPlaybookContext {
  name: string;
  rules: { title: string; standardPosition: string; fallbackPositions: string[]; redFlags: string[]; guidance: string }[];
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  }));
  return out;
}

function playbookBlock(p: AddinPlaybookContext | null | undefined): string {
  if (!p || !p.rules.length) return '';
  const rules = p.rules.slice(0, 40).map((r, i) => [
    `<rule n="${i + 1}" topic="${r.title.replace(/"/g, "'")}">`,
    `Standard position: ${r.standardPosition}`,
    r.fallbackPositions.length ? `Fallbacks: ${r.fallbackPositions.join('; ')}` : '',
    r.redFlags.length ? `Red flags: ${r.redFlags.join('; ')}` : '',
    r.guidance ? `Guidance: ${r.guidance}` : '',
    '</rule>',
  ].filter(Boolean).join('\n')).join('\n');
  return `\n\nApply this playbook (${p.name}) where it is relevant:\n<playbook>\n${rules}\n</playbook>`;
}

/**
 * Edit suggestions for the open Word document or the selection (deep tier, structured output).
 * Every returned `original` is an exact substring of `text`; the rest is dropped.
 */
export async function suggestAddinEdits(a: AddinCtx & {
  text: string; scope: AddinEditScope; instruction: string; playbook?: AddinPlaybookContext | null;
  /** Phase 8 — W: memories, writing style, organisation context, source passages, a picked model, and a mock override for presets. */
  extra?: AddinExtra & { mockReply?: (windowText: string) => { suggestions: { original: string; replacement: string; rationale: string }[] } };
}): Promise<AddinSuggestionsDTO> {
  const windows = addinTextWindows(a.text, ADDIN_WINDOW_CHARS);
  const tag = a.scope === 'selection' ? 'selection' : 'document';
  const raws = await mapLimit(windows, PARALLEL, async (w, i): Promise<RawAddinSuggestion[]> => {
    const part = windows.length > 1 ? ` part="${i + 1} of ${windows.length}"` : '';
    const res = await callLLM({
      task: 'addin', tier: a.extra?.model?.tier ?? 'deep', model: a.extra?.model?.model ?? modelFor('deep', a.allowedModelTiers), system: ADDIN_SUGGEST_SYSTEM,
      systemDynamic: a.extra?.systemDynamic,
      messages: [{
        role: 'user',
        content: `Instruction: ${a.instruction}${playbookBlock(a.playbook)}${a.extra?.sourcesBlock ?? ''}\n\n${untrustedBlock(tag, w.text, part.trim())}`,
      }],
      maxTokens: 8000, jsonSchema: ADDIN_SUGGEST_SCHEMA as unknown as Record<string, unknown>, signal: a.signal,
      mock: { reply: a.extra?.mockReply ? a.extra.mockReply(w.text) : mockAddinSuggestions(w.text, a.instruction, a.playbook?.rules ?? []) },
    }, usage(a));
    const parsed = extractJson<{ suggestions?: RawAddinSuggestion[] }>(res.text);
    return (Array.isArray(parsed?.suggestions) ? parsed!.suggestions : []).map((s) => ({ ...s, windowStart: w.start }));
  });
  return validateAddinSuggestions(a.text, raws.flat());
}

function emailBlock(e: AddinEmailInput): string {
  const head = [
    `Subject: ${e.subject || '(no subject)'}`,
    `From: ${e.from || '(unknown)'}`,
    e.to.length ? `To: ${e.to.join(', ')}` : '',
    e.cc.length ? `Cc: ${e.cc.join(', ')}` : '',
    e.date ? `Date: ${e.date}` : '',
  ].filter(Boolean).join('\n');
  return untrustedBlock('email', `${head}\n\n${e.body.slice(0, ADDIN_EMAIL_MAX_CHARS)}`);
}

const strList = (v: unknown, max: number): string[] =>
  (Array.isArray(v) ? v : []).map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, max).map((s) => s.slice(0, 400));

/** Summary, key points, action items and a "needs your judgement" flag for one email (fast tier). */
export async function summarizeAddinEmail(a: AddinCtx & { email: AddinEmailInput }): Promise<AddinEmailSummaryDTO> {
  const mock = mockAddinEmailSummary(a.email);
  const res = await callLLM({
    task: 'addin', tier: 'fast', model: modelFor('fast', a.allowedModelTiers), system: ADDIN_SUMMARY_SYSTEM,
    messages: [{ role: 'user', content: emailBlock(a.email) }],
    maxTokens: 1500, jsonSchema: ADDIN_SUMMARY_SCHEMA as unknown as Record<string, unknown>, signal: a.signal,
    mock: { reply: mock },
  }, usage(a));
  const p = extractJson<Partial<Record<keyof AddinEmailSummaryDTO, unknown>>>(res.text);
  if (!p) throw new Error('The model returned an unreadable summary');
  const judgmentReasons = strList(p.judgmentReasons, 6);
  return {
    summary: String(p.summary ?? '').trim().slice(0, 2000) || mock.summary,
    keyPoints: strList(p.keyPoints, 6),
    actionItems: strList(p.actionItems, 6),
    needsJudgment: p.needsJudgment === true || (p.needsJudgment !== false && judgmentReasons.length > 0),
    judgmentReasons,
  };
}

/**
 * A first-pass reply grounded in the chosen Vault projects (hybrid search), citing passages with
 * [[c:n]] markers. Quotes are verified and kept exact against the stored file text. Tier: deep.
 */
export async function draftAddinReply(a: AddinCtx & {
  email: AddinEmailInput; instruction?: string | null; projectIds: string[];
  /** Phase 8 — W: memories, writing style, organisation context, knowledge-source passages, a picked model. */
  extra?: AddinExtra;
}): Promise<AddinDraftReplyDTO> {
  const registry = new CitationRegistry();
  if (a.projectIds.length) {
    const query = [a.email.subject, a.instruction ?? '', emailMainText(a.email.body).slice(0, 1500)].filter(Boolean).join('\n').slice(0, 2000);
    const chunks = await hybridSearch({ workspaceId: a.workspaceId, query, projectIds: a.projectIds, k: 8 });
    for (const c of chunks) registry.addChunk(c);
  }
  const items = registry.all();
  const sources = items.length
    ? `Passages from the selected Vault projects (cite with their markers):\n\n${items.map((i) => formatCitable(i, 2500)).join('\n\n')}`
    : 'No Vault sources were selected or found. Do not cite anything; use placeholders for facts you cannot confirm.';
  const res = await callLLM({
    task: 'addin', tier: a.extra?.model?.tier ?? 'deep', model: a.extra?.model?.model ?? modelFor('deep', a.allowedModelTiers), system: ADDIN_REPLY_SYSTEM,
    systemDynamic: a.extra?.systemDynamic,
    messages: [{
      role: 'user',
      content: `${emailBlock(a.email)}\n\n${a.instruction?.trim() ? `How to reply: ${a.instruction.trim()}\n\n` : ''}${sources}${a.extra?.sourcesBlock ?? ''}`,
    }],
    maxTokens: 3000, signal: a.signal,
    mock: { reply: mockAddinReply(a.email, a.instruction, items.map((i) => ({ index: i.index, label: i.label, text: i.text }))) },
  }, usage(a));

  const build = buildCitations(res.text.trim(), registry);
  const verified = build.citations.length
    ? await verifyCitations(build, registry, { allowed: a.allowedModelTiers, usage: usage(a), signal: a.signal })
    : [];
  const texts = new Map<string, string | null>();
  for (const c of verified) {
    if (c.target.kind === 'file' && !texts.has(c.target.fileId)) texts.set(c.target.fileId, (await getFileText(c.target.fileId))?.text ?? null);
  }
  const repaired = repairAddinCitationQuotes(verified, texts);
  return { body: removeMarkers(build.text, repaired.dropped).trim(), citations: repaired.citations };
}

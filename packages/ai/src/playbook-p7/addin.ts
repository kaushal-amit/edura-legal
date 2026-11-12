/**
 * Phase 7 — D7: Word add-in additions. Alternative wordings per edit (shown side by side in the pane) and
 * running a text-based custom agent (Agent Builder) over the open document.
 */
import {
  type AddinAlternativeDTO, type AddinAlternativesDTO, type AddinEditScope, type CustomAgentConfig, type ModelTier,
} from '@edura/shared';
import {
  addinTextWindows, mockAddinSuggestions, occurrencesOf, plainEnglishRewrite, untrustedBlock, validateAddinSuggestions,
} from '../addin/heuristics.js';
import type { AddinExtra } from '../addin-p8/context.js';
import { templateSections } from '../agent-builder/template.js';
import { findExact } from '../contracts/heuristics.js';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { MOCK_PREFIX } from '../llm/mock.js';
import { modelFor } from '../routing.js';
import { textPassages } from './analyze.js';
import { P7_ALTERNATIVES_SCHEMA, P7_ALTERNATIVES_SYSTEM, P7_WORD_AGENT_SYSTEM } from './prompts.js';

interface AddinCtx { workspaceId: string; userId: string | null; allowedModelTiers?: ModelTier[]; signal?: AbortSignal }
const usage = (c: AddinCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, feature: 'addin' });
const WINDOW = 60_000;

export interface AddinP7Playbook {
  name: string;
  rules: { title: string; standardPosition: string; fallbackPositions: string[]; redFlags: string[]; guidance: string }[];
}

function playbookBlock(p: AddinP7Playbook | null | undefined): string {
  if (!p?.rules.length) return '';
  const rules = p.rules.slice(0, 40).map((r, i) => [
    `<rule n="${i + 1}" topic="${r.title.replace(/"/g, "'")}">`, `Standard position: ${r.standardPosition}`,
    r.fallbackPositions.length ? `Fallbacks (in order): ${r.fallbackPositions.join('; ')}` : '',
    r.redFlags.length ? `Unacceptable: ${r.redFlags.join('; ')}` : '', r.guidance ? `Guidance: ${r.guidance}` : '', '</rule>',
  ].filter(Boolean).join('\n')).join('\n');
  return `\n\nApply this playbook (${p.name}) where it is relevant:\n<playbook>\n${rules}\n</playbook>`;
}

const noDot = (s: string) => s.replace(/[.;:,]\s*$/, '');

/** Deterministic variants of a sentence for the mock (distinct from each other and from the original). */
export function mockAlternatives(original: string, base: { replacement: string; rationale: string }, count: number): AddinAlternativeDTO[] {
  const out: AddinAlternativeDTO[] = [{ label: 'Balanced', replacement: base.replacement, rationale: base.rationale }];
  let concise = original;
  for (let i = 0; i < 4; i++) { const r = plainEnglishRewrite(concise); if (!r) break; concise = r.text; }
  const firm = /\bmay\b/.test(original) ? original.replace(/\bmay\b/, 'shall') : `${noDot(original)}, without exception.`;
  const candidates: AddinAlternativeDTO[] = [
    { label: 'Firm', replacement: firm, rationale: `${MOCK_PREFIX}Tightens the obligation in our favour.` },
    { label: 'Concise', replacement: concise !== original ? concise : `${noDot(original)} (as agreed).`, rationale: `${MOCK_PREFIX}Shorter, plain-English wording.` },
    { label: 'Conciliatory', replacement: `${noDot(original)}, acting reasonably.`, rationale: `${MOCK_PREFIX}Softens the wording to help agreement.` },
  ];
  for (const c of candidates) {
    if (out.length >= count) break;
    if (c.replacement.trim() === original.trim() || out.some((o) => o.replacement.trim() === c.replacement.trim())) continue;
    out.push(c);
  }
  return out;
}

type RawAlt = { original?: unknown; alternatives?: Array<{ label?: unknown; replacement?: unknown; rationale?: unknown }>; windowStart?: number };

/** Validates model output: exact originals (as for single suggestions), 1..count distinct options each. */
export function validateAlternatives(text: string, raws: RawAlt[], count: number): AddinAlternativesDTO {
  const prepared = raws.map((r) => {
    const original = typeof r.original === 'string' ? r.original.replace(/\s?\[\[c:\d+\]\]/g, '').trim() : '';
    const seen = new Set<string>();
    const alternatives: AddinAlternativeDTO[] = [];
    for (const a of Array.isArray(r.alternatives) ? r.alternatives : []) {
      const replacement = typeof a?.replacement === 'string' ? a.replacement.replace(/\s?\[\[c:\d+\]\]/g, '').trim() : null;
      if (replacement === null || replacement === original || seen.has(replacement)) continue;
      seen.add(replacement);
      alternatives.push({
        label: String(a.label ?? '').trim().slice(0, 40) || `Option ${alternatives.length + 1}`,
        replacement, rationale: String(a.rationale ?? '').trim().slice(0, 1200),
      });
      if (alternatives.length >= count) break;
    }
    return { r, original, alternatives };
  }).filter((x) => x.original && x.alternatives.length);
  const base = validateAddinSuggestions(text, prepared.map((x) => ({
    original: x.original, replacement: x.alternatives[0]!.replacement, rationale: x.alternatives[0]!.rationale, windowStart: x.r.windowStart,
  })));
  const resolve = (q: string) => {
    if (occurrencesOf(text, q).length) return q;
    const hit = findExact(text, q);
    return hit ? text.slice(hit.start, hit.end) : null;
  };
  const byOriginal = new Map<string, AddinAlternativeDTO[]>();
  for (const x of prepared) {
    const o = resolve(x.original);
    if (o && !byOriginal.has(o)) byOriginal.set(o, x.alternatives.filter((a) => a.replacement !== o));
  }
  const suggestions = base.suggestions.map((s) => ({
    id: s.id, original: s.original, occurrence: s.occurrence, start: s.start, alternatives: byOriginal.get(s.original) ?? [],
  })).filter((s) => s.alternatives.length);
  return { suggestions, dropped: base.dropped + (raws.length - prepared.length) + (base.suggestions.length - suggestions.length) };
}

/** 2-3 alternative wordings for each proposed edit (deep tier, structured output). */
export async function suggestAddinAlternatives(a: AddinCtx & {
  text: string; scope: AddinEditScope; instruction: string; playbook?: AddinP7Playbook | null; count: number;
  /** Phase 8 — W: memories, writing style, organisation context, source passages, a picked model. */
  extra?: AddinExtra;
}): Promise<AddinAlternativesDTO> {
  const windows = addinTextWindows(a.text, WINDOW);
  const tag = a.scope === 'selection' ? 'selection' : 'document';
  const raws: RawAlt[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, windows.length) }, async () => {
    while (next < windows.length) {
      const i = next++;
      const w = windows[i]!;
      const part = windows.length > 1 ? `part="${i + 1} of ${windows.length}"` : '';
      const base = mockAddinSuggestions(w.text, a.instruction, a.playbook?.rules ?? []);
      const res = await callLLM({
        task: 'addin', tier: a.extra?.model?.tier ?? 'deep', model: a.extra?.model?.model ?? modelFor('deep', a.allowedModelTiers), system: P7_ALTERNATIVES_SYSTEM,
        systemDynamic: a.extra?.systemDynamic,
        messages: [{ role: 'user', content: `Instruction: ${a.instruction}\nOptions per edit: ${a.count}${playbookBlock(a.playbook)}${a.extra?.sourcesBlock ?? ''}\n\n${untrustedBlock(tag, w.text, part)}` }],
        maxTokens: 10_000, jsonSchema: P7_ALTERNATIVES_SCHEMA, signal: a.signal,
        mock: { reply: { suggestions: base.suggestions.map((s) => ({ original: s.original, alternatives: mockAlternatives(s.original, s, a.count) })) } },
      }, usage(a));
      const parsed = extractJson<{ suggestions?: RawAlt[] }>(res.text);
      for (const s of Array.isArray(parsed?.suggestions) ? parsed!.suggestions : []) raws.push({ ...s, windowStart: w.start });
    }
  }));
  return validateAlternatives(a.text, raws, a.count);
}

// ───────────────────────── Custom agents in Word ─────────────────────────

const AGENT_MAX_CHARS = 120_000;

/** Numbered passages of the open document (cited as [[p:n]]). */
export function wordPassages(text: string): { index: number; text: string }[] {
  return textPassages(text.slice(0, AGENT_MAX_CHARS), 1200).map((t, i) => ({ index: i + 1, text: t }));
}

function mockAgentReply(name: string, task: string, template: string, passages: { index: number; text: string }[]): string {
  const sections = templateSections(template);
  const first = (t: string) => {
    const s = t.replace(/\s+/g, ' ').split(/(?<=[.;!?])\s+/)[0] ?? t;
    return s.length > 240 ? `${s.slice(0, 240).replace(/\s+\S*$/, '')}…` : s;
  };
  const lines = [`# ${name}`, '', `${MOCK_PREFIX}Run in Word for: ${(task || 'the open document').replace(/\s+/g, ' ').slice(0, 200)}.`, ''];
  sections.forEach((s, i) => {
    lines.push(`${'#'.repeat(Math.max(2, s.level))} ${s.title}`, '');
    const picks = passages.slice(i * 2, i * 2 + 2);
    if (!picks.length) lines.push('- The document has no further material for this section.');
    for (const p of picks) lines.push(`- ${first(p.text)} [[p:${p.index}]]`);
    lines.push('');
  });
  return lines.join('\n').trim();
}

/** Runs a custom agent's instructions and output template over the document text (one deep-tier call). */
export async function runWordCustomAgent(a: AddinCtx & {
  config: CustomAgentConfig; inputs: Record<string, string>; task: string; text: string; scope: AddinEditScope;
  /** Phase 8 — W: memories, writing style, organisation context, a picked model (the agent's own instructions come first). */
  extra?: AddinExtra;
}): Promise<{ markdown: string; passages: { index: number; text: string }[] }> {
  const passages = wordPassages(a.text);
  const tag = a.scope === 'selection' ? 'selection' : 'document';
  const inputs = Object.entries(a.inputs).map(([k, v]) => {
    const f = a.config.inputs.find((x) => x.key === k);
    return `- ${f?.label ?? k}: ${v}`;
  }).join('\n');
  const dynamic = [
    `<agent name="${a.config.name.replace(/"/g, "'")}">`,
    a.config.description ? `Purpose: ${a.config.description}` : '',
    `Instructions:\n${a.config.instructions || '(none)'}`,
    a.config.outputTemplate.trim() ? `Output template:\n${a.config.outputTemplate}` : '',
    inputs ? `Inputs:\n${inputs}` : '',
    '</agent>',
    a.extra?.systemDynamic ?? '',
  ].filter(Boolean).join('\n\n');
  const task = a.task.trim() || a.config.description.trim() || `Run ${a.config.name}`;
  const res = await callLLM({
    task: 'addin', tier: a.extra?.model?.tier ?? 'deep', model: a.extra?.model?.model ?? modelFor('deep', a.allowedModelTiers), system: P7_WORD_AGENT_SYSTEM, systemDynamic: dynamic,
    messages: [{ role: 'user', content: `Task: ${task}\n\n${untrustedBlock(tag, passages.map((p) => `[p:${p.index}] ${p.text}`).join('\n\n'))}` }],
    maxTokens: 8000, signal: a.signal,
    mock: { reply: mockAgentReply(a.config.name, task, a.config.outputTemplate, passages) },
  }, usage(a));
  const valid = new Set(passages.map((p) => p.index));
  const cited = new Set<number>();
  const markdown = res.text.trim().replace(/\[\[p:(\d+)\]\]/g, (m, n: string) => {
    const i = Number(n);
    if (!valid.has(i)) return '';
    cited.add(i);
    return m;
  });
  return { markdown, passages: passages.filter((p) => cited.has(p.index)) };
}

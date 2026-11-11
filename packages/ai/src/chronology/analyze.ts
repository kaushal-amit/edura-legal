/**
 * The LLM layer of chronology analysis: entity resolution (fast), issue suggestion (deep) and the
 * inconsistency check (deep), each with a structured-output schema and a deterministic mock reply.
 * Model output only refers to the numbers we gave it; it never chooses database ids.
 */
import {
  CHRONOLOGY_ENTITY_KINDS, CHRONOLOGY_INCONSISTENCY_KINDS,
  type ChronologyEntityKind, type ChronologyFactStatus, type ChronologyInconsistencyKind,
} from '@edura/shared';
import { MOCK_PREFIX } from '../llm/mock.js';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { chronologyUsage, type ChronologyLLMContext } from './extract.js';
import { chronologyInconsistencyHints, type HintFact, type InconsistencyHint } from './merge.js';
import {
  CHRONOLOGY_ENTITIES_SCHEMA, CHRONOLOGY_ENTITIES_SYSTEM, CHRONOLOGY_INCONSISTENCY_SCHEMA, CHRONOLOGY_INCONSISTENCY_SYSTEM,
  CHRONOLOGY_ISSUES_SCHEMA, CHRONOLOGY_ISSUES_SYSTEM,
} from './prompts.js';
import { cleanChronologyText, descriptionTerms, normalizeEntityName } from './text.js';

const esc = (s: string) => s.replace(/[<>]/g, '');

// ───────────────────────── Entities ─────────────────────────

export interface EntityNameInput { name: string; kind: ChronologyEntityKind; sample: string }
export interface ExistingEntityInput { name: string; kind: ChronologyEntityKind; aliases: string[] }
export interface EntityCluster { name: string; kind: ChronologyEntityKind; description: string; names: number[]; existing: number | null }

function nameTokens(name: string): string[] {
  return normalizeEntityName(name).split(' ').filter(Boolean);
}

/** Is `short` a shorter form of `long` (surname only, first word(s) of an organisation)? */
function shorterForm(short: string[], long: string[], kind: ChronologyEntityKind): boolean {
  if (!short.length || short.length >= long.length) return false;
  if (kind === 'person') return short.length === 1 && long[long.length - 1] === short[0];
  return short.every((t, i) => long[i] === t);
}

/**
 * Deterministic clustering (mock reply and fallback): names with the same normalised form are one
 * entity; a surname alone ("Patel", "Ms Patel") joins the only full name ending with it; an organisation's
 * leading words ("Northwind") join the only longer organisation starting with them. Existing entities
 * (names and aliases) are matched first. Numbers are 1-based.
 */
export function clusterChronologyEntities(names: EntityNameInput[], existing: ExistingEntityInput[] = []): EntityCluster[] {
  const clusters: (EntityCluster & { keys: string[][] })[] = [];
  existing.forEach((e, i) => {
    clusters.push({ name: e.name, kind: e.kind, description: '', names: [], existing: i + 1, keys: [e.name, ...e.aliases].map(nameTokens).filter((k) => k.length) });
  });
  // Longest names first so short forms can attach to them.
  const order = names.map((n, i) => ({ n, i, t: nameTokens(n.name) })).filter((x) => x.t.length).sort((a, b) => b.t.length - a.t.length || a.i - b.i);
  for (const { n, i, t } of order) {
    const key = t.join(' ');
    let target = clusters.find((c) => c.keys.some((k) => k.join(' ') === key) && (c.kind === n.kind || c.existing !== null));
    if (!target) {
      const candidates = clusters.filter((c) => (c.kind === n.kind) && c.keys.some((k) => shorterForm(t, k, n.kind)));
      if (candidates.length === 1) target = candidates[0];
    }
    if (target) {
      target.names.push(i + 1);
      if (!target.keys.some((k) => k.join(' ') === key)) target.keys.push(t);
      if (target.existing === null && t.length > nameTokens(target.name).length) target.name = n.name;
    } else {
      clusters.push({ name: n.name, kind: n.kind, description: '', names: [i + 1], existing: null, keys: [t] });
    }
  }
  return clusters.filter((c) => c.names.length).map(({ keys: _k, ...c }) => ({ ...c, names: c.names.sort((a, b) => a - b) }));
}

/** Cluster new names into entities (fast tier). Every name ends up in exactly one cluster. */
export async function resolveChronologyEntities(a: ChronologyLLMContext & {
  names: EntityNameInput[]; existing: ExistingEntityInput[];
}): Promise<EntityCluster[]> {
  if (!a.names.length) return [];
  const fallback = clusterChronologyEntities(a.names, a.existing);
  const res = await callLLM({
    task: 'chronology', tier: 'fast', model: modelFor('fast', a.allowed), system: CHRONOLOGY_ENTITIES_SYSTEM,
    messages: [{
      role: 'user',
      content: `New names:\n${a.names.map((n, i) => `${i + 1}. ${esc(n.name)} (${n.kind}) — e.g. "${esc(n.sample.slice(0, 200))}"`).join('\n')}\n\nExisting entities:\n${
        a.existing.length ? a.existing.map((e, i) => `${i + 1}. ${esc(e.name)} (${e.kind})${e.aliases.length ? ` aka ${e.aliases.map(esc).join(', ')}` : ''}`).join('\n') : '(none)'}`,
    }],
    maxTokens: 8000, jsonSchema: CHRONOLOGY_ENTITIES_SCHEMA, signal: a.signal,
    mock: { reply: { clusters: fallback } },
  }, chronologyUsage(a));
  const parsed = extractJson<{ clusters?: Array<Record<string, unknown>> }>(res.text);
  if (!parsed?.clusters) return fallback;
  const used = new Set<number>();
  const out: EntityCluster[] = [];
  for (const c of parsed.clusters) {
    const nums = (Array.isArray(c.names) ? c.names : []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= a.names.length && !used.has(n));
    if (!nums.length) continue;
    nums.forEach((n) => used.add(n));
    const ex = Number(c.existing);
    out.push({
      name: cleanChronologyText(String(c.name ?? ''), 200) || a.names[nums[0]! - 1]!.name,
      kind: (CHRONOLOGY_ENTITY_KINDS as readonly string[]).includes(String(c.kind)) ? c.kind as ChronologyEntityKind : a.names[nums[0]! - 1]!.kind,
      description: cleanChronologyText(String(c.description ?? ''), 300),
      names: nums,
      existing: Number.isInteger(ex) && ex >= 1 && ex <= a.existing.length ? ex : null,
    });
  }
  // Names the model left out keep their own cluster.
  a.names.forEach((n, i) => {
    if (!used.has(i + 1)) out.push({ name: n.name, kind: n.kind, description: '', names: [i + 1], existing: null });
  });
  return out;
}

// ───────────────────────── Prompt rendering of facts ─────────────────────────

export interface PromptFact {
  n: number;
  iso: string | null;
  dateText: string;
  description: string;
  status: ChronologyFactStatus;
  significance: string;
  entities: string[];
  issues: string[];
  source: string;
  quote: string;
}

export function renderPromptFacts(facts: PromptFact[]): string {
  return facts.map((f) => `F${f.n} [${f.iso ?? 'undated'}${f.dateText && f.dateText !== f.iso ? `; "${esc(f.dateText)}"` : ''}] (${f.status}, ${f.significance}) ${esc(f.description)}`
    + `${f.entities.length ? `\n   people/orgs: ${f.entities.map(esc).join('; ')}` : ''}`
    + `${f.issues.length ? `\n   issue labels: ${f.issues.map(esc).join('; ')}` : ''}`
    + `${f.source ? `\n   source: ${esc(f.source)}${f.quote ? ` — "${esc(f.quote.slice(0, 300))}"` : ''}` : ''}`).join('\n');
}

const contextBlock = (perspective?: string, name?: string) => [
  name ? `Chronology: ${esc(name)}` : '',
  perspective?.trim() ? `Case theory / perspective: ${esc(perspective.trim().slice(0, 2000))}` : '',
].filter(Boolean).join('\n');

// ───────────────────────── Issues ─────────────────────────

export interface SuggestedIssue { name: string; description: string; facts: number[] }

/** Mock / fallback: group facts by the issue labels found during extraction (most used first, at most 8). */
export function mockChronologyIssues(facts: PromptFact[]): SuggestedIssue[] {
  const groups = new Map<string, { name: string; facts: number[] }>();
  for (const f of facts) {
    for (const label of f.issues) {
      const key = [...descriptionTerms(label)].join(' ') || label.toLowerCase();
      const g = groups.get(key) ?? { name: label.trim(), facts: [] };
      if (!g.facts.includes(f.n)) g.facts.push(f.n);
      groups.set(key, g);
    }
  }
  return [...groups.values()].sort((a, b) => b.facts.length - a.facts.length).slice(0, 8).map((g) => ({
    name: g.name, description: `${MOCK_PREFIX}Facts bearing on ${g.name.toLowerCase()} (${g.facts.length}).`, facts: g.facts,
  }));
}

/** Suggest the issues that organise the record (deep tier). */
export async function suggestChronologyIssues(a: ChronologyLLMContext & { facts: PromptFact[]; perspective?: string; chronologyName?: string }): Promise<SuggestedIssue[]> {
  if (!a.facts.length) return [];
  const res = await callLLM({
    task: 'chronology', tier: 'deep', model: modelFor('deep', a.allowed), system: CHRONOLOGY_ISSUES_SYSTEM,
    messages: [{ role: 'user', content: `${contextBlock(a.perspective, a.chronologyName)}\n\n<facts>\n${renderPromptFacts(a.facts)}\n</facts>` }],
    maxTokens: 6000, jsonSchema: CHRONOLOGY_ISSUES_SCHEMA, signal: a.signal,
    mock: { reply: { issues: mockChronologyIssues(a.facts) } },
  }, chronologyUsage(a));
  const parsed = extractJson<{ issues?: Array<Record<string, unknown>> }>(res.text);
  const valid = new Set(a.facts.map((f) => f.n));
  return (parsed?.issues ?? []).map((i) => ({
    name: cleanChronologyText(String(i.name ?? ''), 200),
    description: cleanChronologyText(String(i.description ?? ''), 2000),
    facts: [...new Set((Array.isArray(i.facts) ? i.facts : []).map(Number).filter((n) => valid.has(n)))],
  })).filter((i) => i.name).slice(0, 12);
}

// ───────────────────────── Inconsistencies ─────────────────────────

export interface DetectedInconsistency { kind: ChronologyInconsistencyKind; facts: number[]; explanation: string; origin: 'ai' | 'rule' }

/** The inconsistency check over one window of date-sorted facts (deep tier). */
export async function detectChronologyInconsistencies(a: ChronologyLLMContext & {
  facts: PromptFact[]; perspective?: string; chronologyName?: string;
}): Promise<DetectedInconsistency[]> {
  if (a.facts.length < 2) return [];
  const hints: InconsistencyHint[] = chronologyInconsistencyHints(a.facts.map<HintFact>((f) => ({
    n: f.n, iso: f.iso, description: f.description, status: f.status, entities: f.entities,
  })));
  const res = await callLLM({
    task: 'chronology', tier: 'deep', model: modelFor('deep', a.allowed), system: CHRONOLOGY_INCONSISTENCY_SYSTEM,
    messages: [{
      role: 'user',
      content: `${contextBlock(a.perspective, a.chronologyName)}\n\n<facts>\n${renderPromptFacts(a.facts)}\n</facts>\n\nAutomatic hints (may be wrong):\n${
        hints.length ? hints.map((h) => `- ${h.kind}: F${h.facts.join(', F')}: ${h.explanation}`).join('\n') : '(none)'}`,
    }],
    maxTokens: 8000, jsonSchema: CHRONOLOGY_INCONSISTENCY_SCHEMA, signal: a.signal,
    mock: { reply: { inconsistencies: hints.map((h) => ({ kind: h.kind, facts: h.facts, explanation: `${MOCK_PREFIX}${h.explanation}` })) } },
  }, chronologyUsage(a));
  const parsed = extractJson<{ inconsistencies?: Array<Record<string, unknown>> }>(res.text);
  if (!parsed) throw new Error('The model returned an unreadable inconsistency check');
  const valid = new Set(a.facts.map((f) => f.n));
  const hintKeys = new Set(hints.map((h) => [...h.facts].sort().join(',')));
  return (parsed.inconsistencies ?? []).map((i) => {
    const facts = [...new Set((Array.isArray(i.facts) ? i.facts : []).map(Number).filter((n) => valid.has(n)))];
    return {
      kind: (CHRONOLOGY_INCONSISTENCY_KINDS as readonly string[]).includes(String(i.kind)) ? i.kind as ChronologyInconsistencyKind : 'conflict',
      facts,
      explanation: cleanChronologyText(String(i.explanation ?? ''), 2000),
      origin: (hintKeys.has([...facts].sort().join(',')) && String(i.explanation ?? '').startsWith(MOCK_PREFIX) ? 'rule' : 'ai') as 'ai' | 'rule',
    };
  }).filter((i) => i.facts.length && i.explanation);
}

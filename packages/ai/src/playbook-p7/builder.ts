/**
 * Phase 7 — D5: the playbook builder conversation. Drafts rules from uploaded templates / precedents (each rule
 * cites the exact source clauses it came from) and tests the draft on a sample contract before it is saved.
 */
import {
  ruleStructure, type BuilderRule, type BuilderTestResultDTO, type ModelTier, type PlaybookSeverity, type ReviewParams,
  type ReviewRule, type RuleSourceCitation,
} from '@edura/shared';
import { overlap } from '../citations.js';
import { clauseUnits, detectContractType, MOCK } from '../contracts/heuristics.js';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { analyzeTextRuleP7, DEFAULT_P7_CONTEXT, textPassages, type P7ReviewContext } from './analyze.js';
import { P7_BUILDER_SCHEMA, P7_BUILDER_SYSTEM } from './prompts.js';

interface Ctx { workspaceId: string; userId?: string | null; allowed?: ModelTier[]; signal?: AbortSignal }
const usage = (c: Ctx) => ({ workspaceId: c.workspaceId, userId: c.userId ?? null, feature: 'contracts' });

export interface BuilderSourceText { id: string; fileId: string | null; fileName: string; text: string }
export interface BuilderPassage { index: number; sourceId: string; fileId: string | null; fileName: string; text: string }

const SEVERITIES: PlaybookSeverity[] = ['low', 'medium', 'high'];
const HIGH = /liabilit|indemn|data|confidential|intellectual|terminat|exclusiv/i;
const MAX_PASSAGES = 80;
/** A numbered sub-clause line ("9.1 ...", "(a) ..."): never a rule title. */
const SUBCLAUSE = /^\s*(?:\d+\.\d+|\([a-z0-9]+\))[.)]?\s/i;

/** Numbered passages of the sources (s:N), in source order. */
export function builderPassages(sources: BuilderSourceText[]): BuilderPassage[] {
  const out: BuilderPassage[] = [];
  for (const s of sources) {
    for (const t of textPassages(s.text, 1200)) {
      if (out.length >= MAX_PASSAGES) return out;
      out.push({ index: out.length + 1, sourceId: s.id, fileId: s.fileId, fileName: s.fileName, text: t });
    }
  }
  return out;
}

/** The clause of a passage that best supports a rule: an exact substring of the passage. */
export function bestClause(p: BuilderPassage, rule: { title: string; standardPosition: string }): string {
  const units = clauseUnits(p.text).filter((u) => !u.heading).map((u) => p.text.slice(u.start, u.end));
  if (!units.length) return p.text.slice(0, 1500);
  const scored = units.map((t) => ({ t, s: 0.6 * overlap(rule.title, t) + 0.4 * overlap(rule.standardPosition, t) }));
  return scored.sort((a, b) => b.s - a.s)[0]!.t.slice(0, 3000);
}

/** Source citations for a rule from cite numbers (unknown numbers are dropped). */
export function citeSources(passages: BuilderPassage[], cites: number[], rule: { title: string; standardPosition: string }): RuleSourceCitation[] {
  const byIndex = new Map(passages.map((p) => [p.index, p]));
  const out: RuleSourceCitation[] = [];
  for (const n of [...new Set(cites)].slice(0, 5)) {
    const p = byIndex.get(n);
    if (p) out.push({ sourceId: p.sourceId, fileId: p.fileId, fileName: p.fileName, quote: bestClause(p, rule) });
  }
  return out;
}

/** Passages that best match a topic (for rules the user adds by name). */
function findSupport(passages: BuilderPassage[], title: string): number[] {
  return passages.map((p) => ({ p, s: overlap(title, p.text) })).filter((x) => x.s >= 0.5).sort((a, b) => b.s - a.s).slice(0, 1).map((x) => x.p.index);
}

let keySeq = 0;
function newKey(existing: BuilderRule[]): string {
  const used = new Set(existing.map((r) => r.key));
  let k: string;
  do { k = `r${Date.now().toString(36).slice(-4)}${++keySeq}`; } while (used.has(k));
  return k;
}

function sentence(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** Mock draft: one rule per headed clause of the sources, citing the clause body. */
export function mockBuilderDraft(passages: BuilderPassage[], partySide: string): BuilderRule[] {
  const rules: BuilderRule[] = [];
  const seen = new Set<string>();
  for (const p of passages) {
    const units = clauseUnits(p.text);
    for (let i = 0; i < units.length && rules.length < 12; i++) {
      const u = units[i]!;
      const line = p.text.slice(u.start, u.end);
      if (!u.heading || SUBCLAUSE.test(line)) continue;
      const rawTitle = line.replace(/^\s*(?:(?:article|section|clause)\s+)?[\dIVXivx]+(?:\.\d+)*[.)]?\s*/i, '').replace(/[.:]$/, '').trim();
      // The clause body is the next unit: a sentence, or a numbered sub-clause that reads like a heading ("10.1 ... English law.").
      const next = units[i + 1];
      const body = next && (!next.heading || SUBCLAUSE.test(p.text.slice(next.start, next.end))) ? next : undefined;
      if (!rawTitle || !body || seen.has(rawTitle.toLowerCase()) || /^(definitions?|parties|recitals?|background|signatures?|schedule)/i.test(rawTitle)) continue;
      seen.add(rawTitle.toLowerCase());
      const title = rawTitle.length > 3 && rawTitle === rawTitle.toUpperCase() ? rawTitle.toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : rawTitle;
      const clause = p.text.slice(body.start, body.end);
      const std = clause.replace(/^\s*\d+(?:\.\d+)*[.)]?\s+/, '').replace(/\s+/g, ' ').trim();
      rules.push({
        key: `r${rules.length + 1}`,
        title,
        standardPosition: std.length > 600 ? `${std.slice(0, 600).replace(/\s+\S*$/, '')}…` : std,
        fallbacks: [],
        unacceptable: [{ deviation: `${title.toLowerCase()} removed or materially narrowed`, reason: 'Departs from our template wording.' }],
        guidance: `${MOCK}Drafted from "${title}" in ${p.fileName}${partySide ? ` (we act for the ${partySide})` : ''}.`,
        severity: HIGH.test(title) ? 'high' : 'medium',
        absenceAcceptable: false,
        sources: [{ sourceId: p.sourceId, fileId: p.fileId, fileName: p.fileName, quote: clause.slice(0, 3000) }],
      });
    }
  }
  return rules;
}

function findRule(draft: BuilderRule[], text: string): BuilderRule | undefined {
  const lc = text.toLowerCase();
  return draft.find((r) => lc.includes(r.title.toLowerCase())) ?? draft.map((r) => ({ r, s: overlap(r.title, text) })).filter((x) => x.s >= 0.99).sort((a, b) => b.s - a.s)[0]?.r;
}

/** Mock builder turn: understands a few plain commands; otherwise drafts (empty draft) or reports. */
export function mockBuilderTurn(a: { message: string; draft: BuilderRule[]; passages: BuilderPassage[]; partySide: string }): {
  reply: string; changes: string[]; rules: Array<BuilderRule & { sourceCites?: number[] }>;
} {
  const msg = a.message.trim();
  const draft = a.draft.map((r) => ({ ...r }));
  if (!draft.length || /\b(draft|generate|start over|redraft)\b/i.test(msg) && !findRule(draft, msg)) {
    const rules = mockBuilderDraft(a.passages, a.partySide);
    return rules.length
      ? { reply: `${MOCK}I drafted ${rules.length} rules from ${new Set(rules.flatMap((r) => r.sources.map((s) => s.fileName))).size} source file(s). Each cites the clause it came from; review the positions and test the draft on a sample contract.`, changes: rules.map((r) => r.title), rules }
      : { reply: `${MOCK}I could not find headed clauses in the sources yet. Upload a template or precedent, or tell me which clauses to cover (for example "add a rule on limitation of liability").`, changes: [], rules: draft };
  }
  const target = findRule(draft, msg);
  let m: RegExpMatchArray | null;
  if (/\b(remove|delete|drop)\b/i.test(msg) && target) {
    return { reply: `${MOCK}Removed "${target.title}".`, changes: [target.title], rules: draft.filter((r) => r.key !== target.key) };
  }
  if ((m = msg.match(/\b(high|medium|low)\b/i)) && /\b(severity|priority|make|set|mark)\b/i.test(msg) && target) {
    target.severity = m[1]!.toLowerCase() as PlaybookSeverity;
    return { reply: `${MOCK}Set "${target.title}" to ${target.severity} severity.`, changes: [target.title], rules: draft };
  }
  if (/\b(absence|absent|omit|omitted|optional|may be left out)\b/i.test(msg) && target) {
    target.absenceAcceptable = !/\bnot\b/i.test(msg);
    return { reply: `${MOCK}"${target.title}": absence is now ${target.absenceAcceptable ? 'acceptable' : 'not acceptable'}.`, changes: [target.title], rules: draft };
  }
  if ((m = msg.match(/fallback[^:]*:\s*(.+)$/i)) && target) {
    target.fallbacks = [...target.fallbacks, { position: sentence(m[1]!), note: '' }].slice(0, 10);
    return { reply: `${MOCK}Added a fallback to "${target.title}".`, changes: [target.title], rules: draft };
  }
  if ((m = msg.match(/(?:unacceptable|red flag|reject)[^:]*:\s*(.+)$/i)) && target) {
    target.unacceptable = [...target.unacceptable, { deviation: m[1]!.trim(), reason: '' }].slice(0, 15);
    return { reply: `${MOCK}Added an unacceptable deviation to "${target.title}".`, changes: [target.title], rules: draft };
  }
  if ((m = msg.match(/\badd (?:a |another )?rule (?:on|for|about|covering) (.+?)(?:[.:]\s*(.*))?$/i))) {
    const title = m[1]!.trim().replace(/^the\s+/i, '').replace(/^\w/, (c) => c.toUpperCase()).slice(0, 200);
    const cites = findSupport(a.passages, title);
    const standardPosition = m[2]?.trim() ? sentence(m[2]) : `Our preferred position on ${title.toLowerCase()}, as in our template.`;
    const rule: BuilderRule & { sourceCites?: number[] } = {
      key: newKey(draft), title, standardPosition, fallbacks: [], unacceptable: [], guidance: '', severity: HIGH.test(title) ? 'high' : 'medium',
      absenceAcceptable: false, sources: [], sourceCites: cites,
    };
    return { reply: `${MOCK}Added a rule on ${title.toLowerCase()}${cites.length ? ' based on the matching source clause' : ''}.`, changes: [title], rules: [...draft, rule] };
  }
  return {
    reply: `${MOCK}The draft has ${draft.length} rules. Ask me to add a rule ("add a rule on governing law"), remove one, change a severity, add a fallback ("fallback for <rule>: <position>") or mark a clause as optional.`,
    changes: [], rules: draft,
  };
}

type RawRule = Partial<Omit<BuilderRule, 'fallbacks' | 'unacceptable'>> & {
  fallbacks?: Array<{ position?: unknown; note?: unknown }>; unacceptable?: Array<{ deviation?: unknown; reason?: unknown }>; sourceCites?: unknown;
};

/** Validates a model draft: keeps known keys' sources when the model gave no cites, clips lengths, drops empty rules. */
export function normaliseBuilderRules(raw: RawRule[], previous: BuilderRule[], passages: BuilderPassage[]): BuilderRule[] {
  const prev = new Map(previous.map((r) => [r.key, r]));
  const out: BuilderRule[] = [];
  const keys = new Set<string>();
  for (const r of raw.slice(0, 60)) {
    const title = String(r.title ?? '').trim().slice(0, 200);
    const standardPosition = String(r.standardPosition ?? '').trim().slice(0, 4000);
    if (!title || !standardPosition) continue;
    let key = String(r.key ?? '').trim().slice(0, 40);
    if (!key || keys.has(key)) key = newKey([...previous, ...out]);
    keys.add(key);
    const cites = Array.isArray(r.sourceCites) ? r.sourceCites.map(Number).filter((n) => Number.isInteger(n)) : [];
    const sources = cites.length ? citeSources(passages, cites, { title, standardPosition })
      : (Array.isArray(r.sources) && r.sources.length ? r.sources : prev.get(key)?.sources ?? []);
    out.push({
      key, title, standardPosition,
      fallbacks: (r.fallbacks ?? []).map((f) => ({ position: String(f?.position ?? '').trim().slice(0, 2000), note: String(f?.note ?? '').trim().slice(0, 1000) })).filter((f) => f.position).slice(0, 10),
      unacceptable: (r.unacceptable ?? []).map((u) => ({ deviation: String(u?.deviation ?? '').trim().slice(0, 1000), reason: String(u?.reason ?? '').trim().slice(0, 1000) })).filter((u) => u.deviation).slice(0, 15),
      guidance: String(r.guidance ?? '').slice(0, 4000),
      severity: SEVERITIES.includes(r.severity as PlaybookSeverity) ? r.severity as PlaybookSeverity : 'medium',
      absenceAcceptable: r.absenceAcceptable === true,
      sources: sources.slice(0, 10),
    });
  }
  return out;
}

/** One conversation turn: the assistant's reply and the complete updated draft. */
export async function builderTurn(a: Ctx & {
  name: string; contractType: string; partySide: string; sources: BuilderSourceText[]; draft: BuilderRule[];
  history: { role: 'user' | 'assistant'; content: string }[]; message: string;
}): Promise<{ reply: string; changes: string[]; rules: BuilderRule[] }> {
  const passages = builderPassages(a.sources);
  const sourceBlock = passages.length
    ? passages.map((p) => `<source cite="s:${p.index}" file="${p.fileName.replace(/"/g, "'")}">\n${p.text.replace(/<\/source/gi, '<\\/source')}\n</source>`).join('\n\n')
    : '(no sources uploaded yet)';
  const draftJson = JSON.stringify(a.draft.map(({ sources, ...r }) => ({ ...r, sourceFiles: [...new Set(sources.map((s) => s.fileName))] })));
  const history = a.history.slice(-12).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 2000)}`).join('\n');
  const mock = mockBuilderTurn({ message: a.message, draft: a.draft, passages, partySide: a.partySide });
  const res = await callLLM({
    task: 'contract', tier: 'deep', model: modelFor('deep', a.allowed), system: P7_BUILDER_SYSTEM,
    messages: [{
      role: 'user',
      content: `Playbook: ${a.name}\nContract type: ${a.contractType || 'General'}\nWe act for: ${a.partySide || '(not stated)'}\n\nSources:\n\n${sourceBlock}\n\nCurrent draft rules (JSON):\n${draftJson}\n\n${history ? `Conversation so far:\n${history}\n\n` : ''}User: ${a.message}`,
    }],
    maxTokens: 12_000, jsonSchema: P7_BUILDER_SCHEMA, signal: a.signal,
    mock: { reply: { ...mock, rules: mock.rules.map((r) => ({ ...r, sourceCites: r.sourceCites ?? [] })) } },
  }, usage(a));
  const parsed = extractJson<{ reply?: string; changes?: unknown[]; rules?: RawRule[] }>(res.text);
  if (!parsed || !Array.isArray(parsed.rules)) throw new Error('The model returned an unreadable draft');
  const rules = normaliseBuilderRules(parsed.rules, a.draft, passages);
  return {
    reply: String(parsed.reply ?? '').trim().slice(0, 4000) || 'Done.',
    changes: (parsed.changes ?? []).map((c) => String(c).trim()).filter(Boolean).slice(0, 30),
    rules,
  };
}

/** A builder rule as the review engine sees it. */
export function builderReviewRule(r: BuilderRule): ReviewRule {
  return {
    title: r.title, standardPosition: r.standardPosition, guidance: r.guidance, severity: r.severity,
    fallbackPositions: r.fallbacks.map((f) => f.position), redFlags: r.unacceptable.map((u) => u.deviation),
    ...ruleStructure({ fallbackPositions: r.fallbacks.map((f) => f.position), redFlags: r.unacceptable.map((u) => u.deviation), fallbacks: r.fallbacks, unacceptable: r.unacceptable, absenceAcceptable: r.absenceAcceptable }),
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  }));
  return out;
}

/** Runs every draft rule on a sample contract (text), in parallel with bounded concurrency. Nothing is stored. */
export async function testDraftPlaybook(a: Ctx & {
  fileName: string; text: string; rules: BuilderRule[]; params?: Partial<ReviewParams>; concurrency?: number;
}): Promise<BuilderTestResultDTO[]> {
  const ctx: P7ReviewContext = { ...DEFAULT_P7_CONTEXT, params: { ...DEFAULT_P7_CONTEXT.params, ...(a.params ?? {}) } };
  return mapLimit(a.rules, a.concurrency ?? 4, async (r): Promise<BuilderTestResultDTO> => {
    try {
      const out = await analyzeTextRuleP7({
        workspaceId: a.workspaceId, userId: a.userId, allowed: a.allowed, signal: a.signal,
        fileId: '00000000-0000-0000-0000-000000000000', fileName: a.fileName, text: a.text, rule: builderReviewRule(r), ctx,
      });
      return {
        ruleKey: r.key, ruleTitle: r.title, label: out.label, matched: out.matched, clauseText: out.clauseText,
        explanation: out.explanation.replace(/\s?\[\[c:\d+\]\]/g, '').trim(), suggestedRedline: out.suggestedRedline, error: null,
      };
    } catch (e) {
      return { ruleKey: r.key, ruleTitle: r.title, label: null, matched: null, clauseText: null, explanation: '', suggestedRedline: null, error: (e as Error).message.slice(0, 500) };
    }
  });
}

/** A default name / type for a new session from its first source. */
export function builderDefaults(fileName: string, text: string): { name: string; contractType: string } {
  return { name: `${fileName.replace(/\.[a-z0-9]+$/i, '')} playbook`.slice(0, 200), contractType: detectContractType(text) };
}

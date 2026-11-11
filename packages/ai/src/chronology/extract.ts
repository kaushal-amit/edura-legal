/**
 * Fact extraction from one window of a document (standard tier, structured output), plus the
 * deterministic mock reply computed from the real window text. No database writes here.
 */
import {
  CHRONOLOGY_DATE_PRECISIONS, CHRONOLOGY_SIGNIFICANCE,
  type ChronologyDatePrecision, type ChronologySignificance, type ModelTier,
} from '@edura/shared';
import { MOCK_PREFIX } from '../llm/mock.js';
import { sentenceSpans } from '../citations.js';
import { extractJson } from '../json.js';
import { callLLM } from '../llm/index.js';
import { modelFor } from '../routing.js';
import { detectChronologyDate, normalizeChronologyDate } from './dates.js';
import { CHRONOLOGY_EXTRACT_SCHEMA, CHRONOLOGY_EXTRACT_SYSTEM } from './prompts.js';
import { cleanChronologyText, detectOrganizations, detectPeople, validateChronologyQuote, type QuoteMatch } from './text.js';

export interface ChronologyLLMContext { workspaceId: string; userId?: string | null; allowed?: ModelTier[]; signal?: AbortSignal }

export function chronologyUsage(c: ChronologyLLMContext) {
  return { workspaceId: c.workspaceId, userId: c.userId ?? null, feature: 'chronology' };
}

/** A fact as the model (or mock) returns it, before validation. */
export interface RawChronologyFact {
  dateText: string;
  dateIso: string | null;
  precision: ChronologyDatePrecision;
  description: string;
  significance: ChronologySignificance;
  people: string[];
  organizations: string[];
  issues: string[];
  quote: string;
}

/** A validated fact: normalised date and an exact quote located in the file text. */
export interface ExtractedChronologyFact {
  dateText: string;
  iso: string | null;
  dateStart: Date | null;
  precision: ChronologyDatePrecision;
  description: string;
  significance: ChronologySignificance;
  people: string[];
  organizations: string[];
  issues: string[];
  quote: QuoteMatch;
}

const KEY_RE = /\b(terminat\w*|breach\w*|signed|executed|agreed|paid|payment|notice|resign\w*|dismiss\w*|fraud\w*|warn\w*|complain\w*|deadline|default\w*|admit\w*|denied|refused|threat\w*|deleted|destroyed)\b/i;
const ISSUE_RULES: [string, RegExp][] = [
  ['Payment', /\b(pay\w*|invoice\w*|fees?|overdue|amount)\b/i],
  ['Termination', /\bterminat\w*\b/i],
  ['Notice', /\b(notice|notif\w*)\b/i],
  ['Breach', /\b(breach\w*|default\w*|fail\w* to)\b/i],
  ['Confidentiality', /\b(confidential\w*|disclos\w*|leak\w*)\b/i],
  ['Knowledge', /\b(knew|aware|told|informed|email\w*|warn\w*)\b/i],
  ['Performance', /\b(deliver\w*|outage|defect\w*|perform\w*|service level)\b/i],
];

/** Deterministic mock extraction: every sentence of the window that states an explicit date becomes a fact. */
export function mockChronologyFacts(windowText: string, opts: { max?: number } = {}): RawChronologyFact[] {
  const out: RawChronologyFact[] = [];
  const max = opts.max ?? 60;
  for (const [s, e] of sentenceSpans(windowText)) {
    if (out.length >= max) break;
    const sentence = windowText.slice(s, e);
    if (sentence.length < 20 || sentence.length > 1200) continue;
    const date = detectChronologyDate(sentence);
    if (!date) continue;
    const organizations = detectOrganizations(sentence);
    const people = detectPeople(sentence, organizations);
    const issues = ISSUE_RULES.filter(([, re]) => re.test(sentence)).map(([n]) => n).slice(0, 3);
    const significance: ChronologySignificance = KEY_RE.test(sentence) ? 'key' : people.length || organizations.length ? 'relevant' : 'background';
    out.push({
      dateText: date.text, dateIso: date.iso, precision: date.precision,
      description: `${MOCK_PREFIX}${cleanChronologyText(sentence, 380)}`,
      significance, people, organizations, issues, quote: sentence,
    });
  }
  return out;
}

const asStrings = (v: unknown, max = 20) => (Array.isArray(v) ? v : []).map((x) => cleanChronologyText(String(x ?? ''), 200)).filter(Boolean).slice(0, max);

/** Validate raw facts against the file text: exact quote (else dropped), normalised date, clamped enums. */
export function validateChronologyFacts(raw: unknown[], fullText: string, window?: { start: number; text: string }): { facts: ExtractedChronologyFact[]; dropped: number } {
  const facts: ExtractedChronologyFact[] = [];
  let dropped = 0;
  for (const r of raw) {
    const o = (r ?? {}) as Record<string, unknown>;
    const description = cleanChronologyText(String(o.description ?? ''));
    const quote = validateChronologyQuote(fullText, String(o.quote ?? ''), window);
    if (!description || !quote) { dropped++; continue; }
    const precision = (CHRONOLOGY_DATE_PRECISIONS as readonly string[]).includes(String(o.precision)) ? String(o.precision) : null;
    let date = normalizeChronologyDate(typeof o.dateIso === 'string' ? o.dateIso : null, precision);
    const dateText = cleanChronologyText(String(o.dateText ?? ''), 200);
    // The model left the date out but the quote states one explicitly.
    if (!date.iso && dateText) {
      const d = detectChronologyDate(dateText);
      if (d) date = normalizeChronologyDate(d.iso, d.precision);
    }
    facts.push({
      dateText: dateText || (date.iso ?? ''),
      iso: date.iso, dateStart: date.dateStart, precision: date.precision,
      description,
      significance: (CHRONOLOGY_SIGNIFICANCE as readonly string[]).includes(String(o.significance)) ? o.significance as ChronologySignificance : 'relevant',
      people: asStrings(o.people), organizations: asStrings(o.organizations), issues: asStrings(o.issues, 5),
      quote,
    });
  }
  return { facts, dropped };
}

/** One structured call over one window of a document. */
export async function extractChronologyFacts(a: ChronologyLLMContext & {
  fileName: string; fullText: string; window: { start: number; text: string }; perspective?: string; chronologyName?: string;
}): Promise<{ facts: ExtractedChronologyFact[]; dropped: number }> {
  const context = [
    a.chronologyName ? `Chronology: ${a.chronologyName}` : '',
    a.perspective?.trim() ? `Case theory / perspective: ${a.perspective.trim().slice(0, 2000)}` : '',
  ].filter(Boolean).join('\n');
  const res = await callLLM({
    task: 'chronology', tier: 'standard', model: modelFor('standard', a.allowed), system: CHRONOLOGY_EXTRACT_SYSTEM,
    messages: [{
      role: 'user',
      content: `${context ? `${context}\n\n` : ''}Document: ${a.fileName.replace(/[<>]/g, '')}\n\n<document>\n${a.window.text}\n</document>`,
    }],
    maxTokens: 16_000, jsonSchema: CHRONOLOGY_EXTRACT_SCHEMA, signal: a.signal,
    mock: { reply: { facts: mockChronologyFacts(a.window.text) } },
  }, chronologyUsage(a));
  const parsed = extractJson<{ facts?: unknown[] }>(res.text);
  if (!parsed || !Array.isArray(parsed.facts)) throw new Error('The model returned unreadable facts');
  return validateChronologyFacts(parsed.facts, a.fullText, a.window);
}

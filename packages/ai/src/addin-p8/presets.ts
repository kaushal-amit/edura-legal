// Phase 8 — W: preset actions for the Word pane (proofread, translate, redact, convert to template, fill template).
// Proofread, translate and convert-to-template are structured prompts that go through the same suggestion pipeline as a
// free-form edit (so every change still arrives as a tracked change), each with a deterministic mock. Redact and fill
// are deterministic and never call a model: redact reuses the DLP detectors, fill substitutes the user's answers.
import {
  ADDIN_TRANSLATE_LANGUAGES, DLP_DETECTORS, DLP_DETECTOR_LABELS, findTemplatePlaceholders, placeholderLiterals, templateKey, toPlaceholder,
  type AddinPlaceholderDTO, type AddinPresetSuggestionDTO, type AddinRedactEntityDTO, type AddinSuggestionDTO, type DlpDetector,
} from '@edura/shared';
import { MOCK, occurrencesOf } from '../addin/heuristics.js';
import { mockTranslation } from '../assist-p7/translate.js';
import { scanText } from '../security/dlp.js';

type RawSuggestion = { original: string; replacement: string; rationale: string };
type Suggestions = { suggestions: RawSuggestion[] };

// ───────────────────────── Instructions (the structured prompts) ─────────────────────────

export const PROOFREAD_INSTRUCTION =
  'Proofread the text. Fix spelling mistakes, typos, grammar, punctuation, repeated words, wrong capitalisation and inconsistent ' +
  'use of defined terms. Make the smallest possible edit for each problem (a word or a short phrase, not a whole sentence). ' +
  'Do not change the meaning, the legal substance, numbering, cross-references, names or figures, and do not restyle sentences that are already correct. ' +
  'The "rationale" names the kind of error (spelling, grammar, punctuation, consistency).';

export function translateInstruction(language: string): string {
  return `Translate the text into ${language}. Return one suggestion per paragraph or heading: "original" is the paragraph copied exactly, ` +
    `"replacement" is its complete translation into ${language}. Keep the legal meaning, numbering, cross-references, figures and any [placeholders] unchanged, ` +
    'translate defined terms consistently, and use the established legal terminology of the target language. Skip text that is already in the target language.';
}

export const TO_TEMPLATE_INSTRUCTION =
  'Convert the text into a reusable template. Replace deal-specific values with descriptive placeholders in square brackets: party names ' +
  '([Party A], [Party B] or a role such as [Supplier]), dates ([Effective Date], [Termination Date]), monetary amounts ([Purchase Price], [Annual Fee]), ' +
  'and other values specific to one deal (addresses, registration numbers, named people) as [Registered Address], [Company Number], [Signatory]. ' +
  'Use the same placeholder for the same value everywhere. Make the smallest edit that swaps the value for the placeholder; do not change any other wording. ' +
  'The "rationale" says what the placeholder stands for.';

// ───────────────────────── Proofread (mock) ─────────────────────────

const TYPOS: Array<[RegExp, string]> = [
  [/\bteh\b/gi, 'the'], [/\brecieve(d|s)?\b/gi, 'receive$1'], [/\boccured\b/gi, 'occurred'], [/\bseperate(ly)?\b/gi, 'separate$1'],
  [/\bdefinately\b/gi, 'definitely'], [/\bagreemnt\b/gi, 'agreement'], [/\badn\b/gi, 'and'], [/\bwich\b/gi, 'which'], [/\bshal\b/gi, 'shall'],
  [/\bthier\b/gi, 'their'], [/\buntill\b/gi, 'until'], [/\baccomodate\b/gi, 'accommodate'], [/\bnotwithstaning\b/gi, 'notwithstanding'],
  [/\bliabilty\b/gi, 'liability'], [/\bconfidentail\b/gi, 'confidential'], [/\bterminiation\b/gi, 'termination'], [/\bobligaton(s)?\b/gi, 'obligation$1'],
  [/\bgoverend\b/gi, 'governed'], [/\bperfom(ed|ance|s)?\b/gi, 'perform$1'], [/\bpayement(s)?\b/gi, 'payment$1'],
];
const ABBREV_BEFORE = /(?:\be\.g|\bi\.e|\betc|\bno|\bart|\bcl|\bsec|\bvs|\binc|\bltd|\bco|\bdr|\bmr|\bmrs|\bms)\.$/i;

const matchCase = (from: string, to: string): string =>
  from === from.toUpperCase() && from.length > 1 ? to.toUpperCase() : /^[A-Z]/.test(from) ? to.charAt(0).toUpperCase() + to.slice(1) : to;

/** Deterministic proofreading: common typos, repeated words, space before punctuation, a lowercase sentence start. */
export function mockProofread(text: string): Suggestions {
  const out: RawSuggestion[] = [];
  const seen = new Set<string>();
  const add = (original: string, replacement: string, why: string) => {
    const key = `${original}\u0000${replacement}`;
    if (original === replacement || seen.has(key)) return;
    seen.add(key);
    out.push({ original, replacement, rationale: `${MOCK}${why}` });
  };
  for (const [re, to] of TYPOS) {
    for (const m of text.matchAll(re)) add(m[0], matchCase(m[0], m[0].replace(re, to)), `Spelling: "${m[0]}".`);
  }
  for (const m of text.matchAll(/\b([A-Za-z]{2,})\s+\1\b/gi)) {
    if (/^(?:that|had)$/i.test(m[1]!)) continue; // "that that" and "had had" can be correct
    add(m[0], m[1]!, `Repeated word: "${m[1]}".`);
  }
  for (const m of text.matchAll(/([A-Za-z0-9)]+)[ \t]+([,;:.!?])(?=\s|$)/g)) add(m[0], `${m[1]}${m[2]}`, 'Punctuation: no space before a punctuation mark.');
  for (const m of text.matchAll(/([.!?])[ \t]+([a-z])([a-z]*)/g)) {
    const before = text.slice(Math.max(0, m.index! - 8), m.index! + 1);
    if (ABBREV_BEFORE.test(before)) continue;
    add(m[0], `${m[1]} ${m[2]!.toUpperCase()}${m[3]}`, 'Capitalisation: a sentence starts with a capital letter.');
  }
  return { suggestions: out.slice(0, 50) };
}

// ───────────────────────── Translate (mock) ─────────────────────────

/** One suggestion per paragraph, using the shared mock translation. */
export function mockTranslateParagraphs(text: string, language: string): Suggestions {
  const out: RawSuggestion[] = [];
  for (const m of text.matchAll(/[^\r\n]+/g)) {
    const para = m[0].trim();
    if (para.length < 3) continue;
    if (para.startsWith(`[${language}]`)) continue;
    out.push({ original: para, replacement: mockTranslation(para, language), rationale: `${MOCK}Translated into ${language}.` });
  }
  return { suggestions: out };
}

export const isKnownLanguage = (l: string): boolean => (ADDIN_TRANSLATE_LANGUAGES as readonly string[]).some((x) => x.toLowerCase() === l.trim().toLowerCase());

// ───────────────────────── Convert to template (mock) ─────────────────────────

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
// A company is capitalised words ending in a legal suffix; "and" never joins two companies into one.
const SUFFIX = String.raw`(?:Inc\.?|LLC|LLP|Ltd\.?|Limited|GmbH|Corp\.?|Corporation|PLC|plc|S\.A\.|AG|LP|Pty Ltd|B\.V\.)(?!\w)`;
const SUFFIX_WORD = String.raw`(?:Inc|LLC|LLP|Ltd|Limited|GmbH|Corp|Corporation|PLC|plc|AG|LP|Pty|S\.A|B\.V)\b`;
const COMPANY_RE = new RegExp(
  String.raw`\b[A-Z][\w&'-]*(?:[ \t]+(?!${SUFFIX_WORD})(?:[A-Z&][\w&'-]*|of))*[ \t]+${SUFFIX}`,
  'g',
);
const DATE_RES = [
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?[ \\t]+(?:${MONTHS})[ \\t,]+\\d{4}\\b`, 'g'),
  new RegExp(`\\b(?:${MONTHS})[ \\t]+\\d{1,2}(?:st|nd|rd|th)?,?[ \\t]+\\d{4}\\b`, 'g'),
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g,
];
const AMOUNT_RES = [
  /[$€£][ \t]?\d[\d,]*(?:\.\d+)?(?:[ \t]?(?:million|billion|thousand|m|bn|k)\b)?/g,
  /\b\d[\d,]*(?:\.\d+)?[ \t]?(?:USD|EUR|GBP|dollars|euros|pounds)\b/g,
];
const PARTY_LETTERS = 'ABCDEFGH';

type Detected = { value: string; placeholder: string; kind: 'party' | 'date' | 'amount' };

/** Parties, dates and amounts found by pattern, each with the placeholder that would replace it (the same value gets the same placeholder). */
export function detectTemplateValues(text: string): Detected[] {
  const out: Array<Detected & { at: number }> = [];
  const claimed: Array<[number, number]> = [];
  const free = (s: number, e: number) => !claimed.some(([a, b]) => s < b && e > a);
  const collect = (res: RegExp[], kind: Detected['kind']) => {
    for (const re of res) {
      for (const m of text.matchAll(re)) {
        const value = m[0].trim();
        const s = m.index!; const e = s + m[0].length;
        if (!value || !free(s, e)) continue;
        claimed.push([s, e]);
        out.push({ value, placeholder: '', kind, at: s });
      }
    }
  };
  collect([COMPANY_RE], 'party');
  collect(DATE_RES, 'date');
  collect(AMOUNT_RES, 'amount');
  out.sort((a, b) => a.at - b.at);
  const names = new Map<string, string>();
  const counters = { party: 0, date: 0, amount: 0 };
  for (const o of out) {
    const key = `${o.kind}:${o.value}`;
    if (!names.has(key)) {
      const n = counters[o.kind]++;
      const ctx = text.slice(Math.max(0, o.at - 40), o.at).toLowerCase();
      const label = o.kind === 'party' ? `Party ${PARTY_LETTERS[n] ?? n + 1}`
        : o.kind === 'date' ? (/effective|commenc|start/.test(ctx) ? 'Effective Date' : /terminat|expir|end/.test(ctx) ? 'End Date' : `Date ${n + 1}`)
          : (/fee|price|pay|consider/.test(ctx) ? 'Fee Amount' : `Amount ${n + 1}`);
      const taken = new Set(names.values());
      names.set(key, toPlaceholder(taken.has(toPlaceholder(label)) ? `${label} ${n + 1}` : label));
    }
    o.placeholder = names.get(key)!;
  }
  const seen = new Set<string>();
  return out.filter((o) => { const k = `${o.kind}:${o.value}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map(({ value, placeholder, kind }) => ({ value, placeholder, kind }));
}

export function mockToTemplate(text: string): Suggestions {
  return {
    suggestions: detectTemplateValues(text).map((v) => ({
      original: v.value, replacement: v.placeholder,
      rationale: `${MOCK}${v.kind === 'party' ? 'Party name' : v.kind === 'date' ? 'Date' : 'Amount'} replaced by a placeholder.`,
    })),
  };
}

// ───────────────────────── Redact (deterministic) ─────────────────────────

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function redactionToken(detector: string): string {
  if (detector === 'term') return '[REDACTED]';
  const label = detector.startsWith('custom:') ? detector.slice(7) : detector;
  return `[REDACTED: ${label.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}]`;
}

export const REDACT_ENTITY_TYPES: string[] = [...DLP_DETECTORS];

/**
 * Entities to redact: the DLP detectors (the chosen ones, default all) plus any literal terms. One suggestion per distinct
 * value, replacing every occurrence (`all`), each with the type token that will stand in for it.
 */
export function redactSuggestions(text: string, opts: { entityTypes?: string[]; terms?: string[] } = {}): {
  suggestions: AddinPresetSuggestionDTO[]; entities: AddinRedactEntityDTO[];
} {
  const wanted = (opts.entityTypes?.length ? opts.entityTypes : REDACT_ENTITY_TYPES).filter((d) => REDACT_ENTITY_TYPES.includes(d));
  const found: { detector: string; start: number; end: number; value: string }[] = scanText(text, { detectors: wanted, customPatterns: [], allowList: [] });
  const taken = found.map((m) => [m.start, m.end] as [number, number]);
  for (const term of [...new Set((opts.terms ?? []).map((t) => t.trim()).filter(Boolean))]) {
    for (const m of text.matchAll(new RegExp(escapeRe(term), 'gi'))) {
      const s = m.index!; const e = s + m[0].length;
      if (taken.some(([a, b]) => s < b && e > a)) continue;
      taken.push([s, e]);
      found.push({ detector: 'term', start: s, end: e, value: m[0] });
    }
  }
  found.sort((a, b) => a.start - b.start);
  const labelOf = (d: string) => (d === 'term' ? 'Chosen terms' : (DLP_DETECTOR_LABELS[d as DlpDetector] ?? d));
  const byValue = new Map<string, { detector: string; start: number; count: number }>();
  for (const m of found) {
    const hit = byValue.get(m.value);
    if (hit) hit.count++;
    else byValue.set(m.value, { detector: m.detector, start: m.start, count: 1 });
  }
  const suggestions: AddinPresetSuggestionDTO[] = [];
  let n = 0;
  for (const [value, v] of byValue) {
    suggestions.push({
      id: `r${++n}-${v.start}`, original: value, replacement: redactionToken(v.detector),
      rationale: v.detector === 'term' ? 'Term chosen for redaction.' : `${labelOf(v.detector)} detected.`,
      occurrence: 0, start: v.start, all: true, count: occurrencesOf(text, value).length || v.count, label: v.detector === 'term' ? 'Term' : labelOf(v.detector),
    });
  }
  const counts = new Map<string, number>();
  for (const m of found) counts.set(m.detector, (counts.get(m.detector) ?? 0) + 1);
  const entities = [...counts].map(([detector, count]) => ({ detector, count, label: labelOf(detector) }));
  return { suggestions, entities };
}

// ───────────────────────── Fill template (deterministic) ─────────────────────────

/** Replacements for every placeholder that has an answer; the others are reported as still open. */
export function fillSuggestions(text: string, answers: Record<string, string>): { suggestions: AddinPresetSuggestionDTO[]; placeholders: AddinPlaceholderDTO[] } {
  const byKey = new Map<string, string>();
  for (const [label, value] of Object.entries(answers)) if (value.trim()) byKey.set(templateKey(label), value.trim());
  const suggestions: AddinPresetSuggestionDTO[] = [];
  const placeholders = findTemplatePlaceholders(text).map((p) => ({ ...p, value: byKey.get(p.key) ?? null }));
  let n = 0;
  for (const p of placeholders) {
    if (p.value === null) continue;
    for (const literal of placeholderLiterals(text, p.key)) {
      const occ = occurrencesOf(text, literal);
      suggestions.push({
        id: `f${++n}-${occ[0] ?? 0}`, original: literal, replacement: p.value, rationale: `Fills ${literal} from your answers.`,
        occurrence: 0, start: occ[0] ?? 0, all: true, count: occ.length, label: p.label,
      });
    }
  }
  suggestions.sort((a, b) => a.start - b.start);
  return { suggestions, placeholders };
}

/**
 * Model suggestions for convert-to-template come one per span; collapse repeats of the same original into one card that
 * replaces every occurrence, so a party name is swapped everywhere (a tracked-change replacement hides the original from
 * later searches, so occurrence numbers would drift).
 */
export function collapseRepeats(text: string, items: AddinSuggestionDTO[]): AddinPresetSuggestionDTO[] {
  const seen = new Map<string, AddinPresetSuggestionDTO>();
  for (const s of items) {
    if (seen.has(s.original)) continue;
    const count = occurrencesOf(text, s.original).length;
    seen.set(s.original, { ...s, all: count > 1 && s.original.length <= 200, count });
  }
  return [...seen.values()];
}

// ───────────────────────── Prefill (mock) ─────────────────────────

/** Looks for "Label: value" lines, dates, amounts and company names in a file for the placeholders asked about. */
export function mockPrefill(labels: string[], fileText: string): Record<string, string> {
  const out: Record<string, string> = {};
  const values = detectTemplateValues(fileText);
  const parties = values.filter((v) => v.kind === 'party').map((v) => v.value);
  const dates = values.filter((v) => v.kind === 'date').map((v) => v.value);
  const amounts = values.filter((v) => v.kind === 'amount').map((v) => v.value);
  for (const label of labels) {
    const line = new RegExp(`^[ \\t]*${escapeRe(label)}[ \\t]*[:=\\u2013-][ \\t]*(.+?)[ \\t]*$`, 'im').exec(fileText);
    if (line?.[1]) { out[label] = line[1].slice(0, 500); continue; }
    const k = templateKey(label);
    const partyIdx = /^(?:party|company|client|supplier|customer|vendor|recipient|discloser|buyer|seller)\b/.test(k) ? (/\b(?:b|2|two|second)$/.test(k) ? 1 : 0) : -1;
    if (partyIdx >= 0 && parties[partyIdx]) out[label] = parties[partyIdx]!;
    else if (/\bdate\b/.test(k) && dates[0]) out[label] = dates[0]!;
    else if (/\b(?:amount|price|fee|sum|cap|value)\b/.test(k) && amounts[0]) out[label] = amounts[0]!;
  }
  return out;
}

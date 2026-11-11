// Phase 5 — DLP: deterministic PII detectors (regex + checksum + context) and stable-token redaction.
// Never log or persist matched values: callers only ever get counts per detector.
import type { DlpDetector, DlpMode, DlpScope } from '@edura/shared';

export interface DlpCustomPattern { name: string; pattern: string }
export interface DlpPolicyLike {
  mode: DlpMode;
  detectors: readonly string[];
  customPatterns?: readonly DlpCustomPattern[];
  allowList?: readonly string[];
  scope?: Partial<DlpScope>;
}

export interface DlpMatch { detector: string; start: number; end: number; value: string }

// ───────────────────────── checksums ─────────────────────────

export function luhnValid(digits: string): boolean {
  if (!/^\d{12,19}$/.test(digits)) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** ISO 13616 IBAN lengths per country (the common ones; unknown countries only need 15–34 chars). */
const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AE: 23, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18,
  EE: 20, ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, HR: 21, HU: 28, IE: 22, IL: 23,
  IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19,
  MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, SA: 24, SE: 24, SI: 19,
  SK: 24, SM: 27, TN: 24, TR: 26, UA: 29, VG: 24, XK: 20,
};

export function ibanValid(raw: string): boolean {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const expected = IBAN_LENGTHS[iban.slice(0, 2)];
  if (expected && iban.length !== expected) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + (d.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

export function ssnValid(area: string, group: string, serial: string): boolean {
  const a = Number(area);
  return a !== 0 && a !== 666 && a < 900 && group !== '00' && serial !== '0000';
}

const NI_BAD_PREFIX = new Set(['BG', 'GB', 'NK', 'KN', 'TN', 'NT', 'ZZ']);

// ───────────────────────── detectors ─────────────────────────

type Finder = (text: string) => { start: number; end: number }[];

function allMatches(re: RegExp, text: string, accept: (m: RegExpExecArray) => { start: number; end: number } | null): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = g.exec(text)) && guard++ < 10_000) {
    if (m[0].length === 0) { g.lastIndex++; continue; }
    const r = accept(m);
    if (r) out.push(r);
  }
  return out;
}

const before = (text: string, idx: number, n = 40) => text.slice(Math.max(0, idx - n), idx).toLowerCase();

const FINDERS: Record<DlpDetector, Finder> = {
  email: (t) => allMatches(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}/, t,
    (m) => ({ start: m.index, end: m.index + m[0].length })),

  card: (t) => allMatches(/(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])/, t, (m) => {
    const digits = m[0].replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19 || !/^(?:4|5[1-5]|2[2-7]|3[47]|3[0689]|6|1|35)/.test(digits)) return null;
    return luhnValid(digits) ? { start: m.index, end: m.index + m[0].length } : null;
  }),

  iban: (t) => allMatches(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/, t, (m) => {
    // Trim trailing words that the greedy group swallowed (e.g. "… 00 and"), keep the longest valid prefix.
    let s = m[0];
    while (s.length >= 15) {
      if (ibanValid(s)) return { start: m.index, end: m.index + s.length };
      s = s.slice(0, -1).trimEnd();
    }
    return null;
  }),

  us_ssn: (t) => [
    ...allMatches(/(?<![\d-])(\d{3})-(\d{2})-(\d{4})(?![\d-])/, t, (m) =>
      ssnValid(m[1]!, m[2]!, m[3]!) ? { start: m.index, end: m.index + m[0].length } : null),
    // Bare 9 digits only next to an SSN context word.
    ...allMatches(/(?<!\d)(\d{3})(\d{2})(\d{4})(?!\d)/, t, (m) =>
      ssnValid(m[1]!, m[2]!, m[3]!) && /\b(ssn|social security|ss#|ss no)\b/.test(before(t, m.index))
        ? { start: m.index, end: m.index + m[0].length } : null),
  ],

  uk_ni: (t) => allMatches(/\b([A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]) ?(\d{2}) ?(\d{2}) ?(\d{2}) ?([A-D])\b/i, t, (m) =>
    NI_BAD_PREFIX.has(m[1]!.toUpperCase()) ? null : { start: m.index, end: m.index + m[0].length }),

  phone: (t) => allMatches(/(?<![\w+])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{1,4}\)[\s.-]?)?\d{2,4}(?:[\s.-]?\d{2,4}){1,4}(?![\w])/, t, (m) => {
    const s = m[0];
    const digits = s.replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 15) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return null; // ISO dates
    const intl = s.startsWith('+') || s.startsWith('(');
    const nanp = /^\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}$/.test(s);
    const ctx = /\b(tel|phone|mobile|mob|cell|fax|call|whatsapp|ph)\b\.?\s*[:#]?\s*$/.test(before(t, m.index, 24));
    if (!intl && !nanp && !ctx) return null;
    if (!intl && !ctx && luhnValid(digits) && digits.length >= 13) return null; // a card, not a phone
    return { start: m.index, end: m.index + s.length };
  }),

  passport: (t) => allMatches(/\bpassport(?:\s+(?:no\.?|number|num\.?|#))?\s*[:#]?\s*([A-Z0-9]{6,9})\b/i, t, (m) => {
    const id = m[1]!;
    if (!/\d/.test(id)) return null;
    const start = m.index + m[0].length - id.length;
    return { start, end: start + id.length };
  }),
};

const TOKEN_LABEL: Record<string, string> = {
  email: 'EMAIL', phone: 'PHONE', card: 'CARD', iban: 'IBAN', us_ssn: 'SSN', uk_ni: 'NINO', passport: 'PASSPORT',
};
export const tokenLabel = (detector: string): string =>
  TOKEN_LABEL[detector] ?? (detector.replace(/^custom:/, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '') || 'PII');

/** Compiles an admin-supplied pattern; returns null (and never throws) for invalid ones. */
export function compileCustomPattern(pattern: string): RegExp | null {
  if (!pattern || pattern.length > 300) return null;
  try {
    const re = new RegExp(pattern, 'gu');
    if (re.test('')) return null; // matches the empty string: useless and loops
    return re;
  } catch {
    return null;
  }
}

export function validateCustomPatterns(patterns: readonly DlpCustomPattern[]): string | null {
  for (const p of patterns) if (!compileCustomPattern(p.pattern)) return `Invalid pattern for "${p.name}"`;
  return null;
}

function allowed(value: string, allowList: readonly string[]): boolean {
  if (!allowList.length) return false;
  const v = value.trim().toLowerCase();
  for (const raw of allowList) {
    const a = raw.trim().toLowerCase();
    if (!a) continue;
    if (a === v) return true;
    if (a.startsWith('@') && v.endsWith(a)) return true;
  }
  return false;
}

/** Scans text with the policy's detectors. Overlapping matches keep the earliest, then longest. */
export function scanText(text: string, policy: Pick<DlpPolicyLike, 'detectors' | 'customPatterns' | 'allowList'>): DlpMatch[] {
  if (!text) return [];
  const found: DlpMatch[] = [];
  for (const d of policy.detectors) {
    const f = FINDERS[d as DlpDetector];
    if (!f) continue;
    for (const r of f(text)) found.push({ detector: d, ...r, value: text.slice(r.start, r.end) });
  }
  for (const c of policy.customPatterns ?? []) {
    const re = compileCustomPattern(c.pattern);
    if (!re) continue;
    for (const r of allMatches(re, text, (m) => ({ start: m.index, end: m.index + m[0].length }))) {
      found.push({ detector: `custom:${c.name}`, ...r, value: text.slice(r.start, r.end) });
    }
  }
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const out: DlpMatch[] = [];
  let lastEnd = -1;
  for (const m of found) {
    if (m.start < lastEnd) continue;
    if (allowed(m.value, policy.allowList ?? [])) continue;
    out.push(m);
    lastEnd = m.end;
  }
  return out;
}

/**
 * Stable tokens within one request: the same value always gets the same token ([EMAIL_1]), and numbering
 * is per detector in order of first appearance.
 */
export class DlpTokenizer {
  private byValue = new Map<string, string>();
  private counters = new Map<string, number>();
  readonly counts: Record<string, number> = {};

  token(detector: string, value: string): string {
    const norm = detector === 'email' ? value.toLowerCase() : value.replace(/[\s-]/g, '');
    const key = `${detector}\u0000${norm}`;
    this.counts[detector] = (this.counts[detector] ?? 0) + 1;
    const hit = this.byValue.get(key);
    if (hit) return hit;
    const label = tokenLabel(detector);
    const n = (this.counters.get(label) ?? 0) + 1;
    this.counters.set(label, n);
    const tok = `[${label}_${n}]`;
    this.byValue.set(key, tok);
    return tok;
  }

  get total(): number { return Object.values(this.counts).reduce((a, b) => a + b, 0); }
}

/** Replaces each match with its stable token. `count` only tallies (warn / block) without changing the text. */
export function redactText(text: string, policy: Pick<DlpPolicyLike, 'detectors' | 'customPatterns' | 'allowList'>, tk = new DlpTokenizer()): { text: string; tokenizer: DlpTokenizer } {
  const matches = scanText(text, policy);
  if (!matches.length) return { text, tokenizer: tk };
  let out = '';
  let pos = 0;
  for (const m of matches) {
    out += text.slice(pos, m.start) + tk.token(m.detector, m.value);
    pos = m.end;
  }
  return { text: out + text.slice(pos), tokenizer: tk };
}

export function countMatches(text: string, policy: Pick<DlpPolicyLike, 'detectors' | 'customPatterns' | 'allowList'>, into: Record<string, number> = {}): Record<string, number> {
  for (const m of scanText(text, policy)) into[m.detector] = (into[m.detector] ?? 0) + 1;
  return into;
}

// ───────────────────────── user text vs source passages ─────────────────────────

/**
 * Source passages are what the app wraps in delimited blocks (`<source cite=…>`, `<document>`, `<email>`, …) or
 * returns as tool results. Everything else in a user message is user-authored (the prompt, instructions).
 */
const SOURCE_TAGS = [
  'source', 'sources', 'document', 'documents', 'passage', 'passages', 'email', 'emails', 'excerpt', 'excerpts',
  'file', 'files', 'attachment', 'attachments', 'contract', 'clause', 'chunk', 'chunks', 'search_results', 'result',
  'results', 'page', 'pages', 'transcript', 'record', 'records', 'opinion', 'statute', 'context', 'evidence', 'thread_history',
];
const SOURCE_BLOCK_RE = new RegExp(`<(${SOURCE_TAGS.join('|')})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, 'gi');

/** Applies `userFn` to user-authored stretches and `sourceFn` to delimited source blocks. */
export function mapSegments(text: string, userFn: (s: string) => string, sourceFn: (s: string) => string): string {
  let out = '';
  let pos = 0;
  SOURCE_BLOCK_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SOURCE_BLOCK_RE.exec(text))) {
    out += userFn(text.slice(pos, m.index)) + sourceFn(m[0]);
    pos = m.index + m[0].length;
  }
  return out + userFn(text.slice(pos));
}

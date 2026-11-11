/**
 * Pure helpers for the Word and Outlook add-ins: suggestion validation, text windows, citation quote
 * repair, and the deterministic mock replies (computed from the real inputs).
 */
import type { AddinEmailInput, AddinEmailSummaryDTO, AddinSuggestionDTO, Citation } from '@edura/shared';
import { overlap, terms } from '../citations.js';
import { findExact } from '../contracts/heuristics.js';

export const MOCK = '(mock) ';

/** Most suggestions kept per request. */
export const ADDIN_MAX_SUGGESTIONS = 50;

export interface RawAddinSuggestion {
  original?: unknown;
  replacement?: unknown;
  rationale?: unknown;
  /** Offset of the window the suggestion came from (searched first). */
  windowStart?: number;
}

const stripCiteMarkers = (s: string) => s.replace(/\s?\[\[c:\d+\]\]/g, '');

/** Start offsets of the non-overlapping occurrences of `needle` in `text` (what Word's search returns). */
export function occurrencesOf(text: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  let i = text.indexOf(needle);
  while (i >= 0) {
    out.push(i);
    i = text.indexOf(needle, i + needle.length);
  }
  return out;
}

/**
 * Keep only suggestions whose `original` is an exact substring of `text`.
 * - A near-exact quote (whitespace or curly quotes differ) is repaired to the exact document span.
 * - No-ops (replacement equals original) and empty originals are dropped.
 * - Overlapping suggestions: the earlier one in the model's list wins.
 * Returned in document order, with the occurrence index Word needs to find the right match.
 */
export function validateAddinSuggestions(text: string, raws: RawAddinSuggestion[]): { suggestions: AddinSuggestionDTO[]; dropped: number } {
  const taken: Array<[number, number]> = [];
  const kept: Omit<AddinSuggestionDTO, 'id' | 'occurrence'>[] = [];
  let dropped = 0;
  for (const r of raws) {
    if (kept.length >= ADDIN_MAX_SUGGESTIONS) { dropped++; continue; }
    const quote = typeof r.original === 'string' ? stripCiteMarkers(r.original).trim() : '';
    const replacement = typeof r.replacement === 'string' ? stripCiteMarkers(r.replacement).trim() : null;
    const rationale = typeof r.rationale === 'string' ? stripCiteMarkers(r.rationale).trim().slice(0, 1200) : '';
    if (!quote || replacement === null) { dropped++; continue; }

    // Exact occurrences first (from the suggestion's own window), then a whitespace/quote-tolerant match.
    let original = quote;
    let candidates = occurrencesOf(text, quote);
    if (!candidates.length) {
      const hit = findExact(text, quote);
      if (hit) {
        original = text.slice(hit.start, hit.end);
        candidates = occurrencesOf(text, original);
      }
    }
    if (!candidates.length) { dropped++; continue; }
    if (replacement === original) { dropped++; continue; }
    const from = typeof r.windowStart === 'number' ? r.windowStart : 0;
    const ordered = [...candidates.filter((c) => c >= from), ...candidates.filter((c) => c < from)];
    const free = ordered.find((s) => !taken.some(([a, b]) => s < b && s + original.length > a));
    if (free === undefined) { dropped++; continue; }
    taken.push([free, free + original.length]);
    kept.push({ original, replacement, rationale, start: free });
  }
  kept.sort((a, b) => a.start - b.start);
  const suggestions = kept.map((k, i) => ({
    ...k,
    id: `s${i + 1}-${k.start}`,
    occurrence: occurrencesOf(text, k.original).indexOf(k.start),
  }));
  return { suggestions, dropped };
}

/** Split long text into windows at paragraph breaks, each at most `maxChars` (about 15k tokens per 60k chars). */
export function addinTextWindows(text: string, maxChars = 60_000): { start: number; text: string }[] {
  if (text.length <= maxChars) return [{ start: 0, text }];
  const out: { start: number; text: string }[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars);
    if (end < text.length) {
      const para = Math.max(text.lastIndexOf('\n', end), text.lastIndexOf('\r', end));
      if (para > start + maxChars * 0.5) end = para + 1;
      else {
        const sp = text.lastIndexOf(' ', end);
        if (sp > start + maxChars * 0.5) end = sp + 1;
      }
    }
    out.push({ start, text: text.slice(start, end) });
    start = end;
  }
  return out;
}

/** Sentence spans (ends at . ! ? or a line break), as [start, end) offsets. */
export function addinSentences(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  // A period between digits ("1.2", "3.5%") does not end a sentence.
  const re = /(?:[^.!?\r\n]|\.(?=\d))+(?:[.!?]+["”’)]*|(?=[\r\n])|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    let s = m.index; let e = m.index + m[0].length;
    while (s < e && /\s/.test(text[s]!)) s++;
    while (e > s && /\s/.test(text[e - 1]!)) e--;
    if (e - s >= 3) spans.push([s, e]);
  }
  return spans;
}

/** Wrap untrusted text in a delimited block, neutralising a forged closing tag. */
export function untrustedBlock(tag: 'document' | 'email' | 'selection', body: string, attrs = ''): string {
  const safe = body.replace(new RegExp(`</${tag}`, 'gi'), `<\\/${tag}`);
  return `<${tag}${attrs ? ' ' + attrs : ''}>\n${safe}\n</${tag}>`;
}

// ───────────────────────── Mock: edit suggestions ─────────────────────────

const PLAIN_ENGLISH: Array<[RegExp, string, string]> = [
  [/\bin the event that\b/i, 'if', '"in the event that" → "if"'],
  [/\bpursuant to\b/i, 'under', '"pursuant to" → "under"'],
  [/\bprior to\b/i, 'before', '"prior to" → "before"'],
  [/\bin order to\b/i, 'to', '"in order to" → "to"'],
  [/\bnotwithstanding the foregoing\b/i, 'despite the above', '"notwithstanding the foregoing" → "despite the above"'],
  [/\bforthwith\b/i, 'immediately', '"forthwith" → "immediately"'],
  [/\butili[sz]e\b/i, 'use', '"utilise" → "use"'],
  [/\bcommence\b/i, 'begin', '"commence" → "begin"'],
  [/\bshall\b/, 'must', '"shall" → "must"'],
];

function matchCase(found: string, repl: string): string {
  return /^[A-Z]/.test(found) ? repl[0]!.toUpperCase() + repl.slice(1) : repl;
}

/** Apply the first plain-English rewrite that matches; null when none does. */
export function plainEnglishRewrite(sentence: string): { text: string; note: string } | null {
  for (const [re, repl, note] of PLAIN_ENGLISH) {
    const m = re.exec(sentence);
    if (m) return { text: sentence.slice(0, m.index) + matchCase(m[0], repl) + sentence.slice(m.index + m[0].length), note };
  }
  return null;
}

export interface AddinPlaybookRuleLike { title: string; standardPosition: string; redFlags: string[] }

/**
 * Deterministic suggestions for mock mode: up to three sentences of the window, preferring ones that
 * share terms with the instruction (or a playbook rule), rewritten with simple plain-English rules.
 */
export function mockAddinSuggestions(text: string, instruction: string, rules: AddinPlaybookRuleLike[] = []): { suggestions: { original: string; replacement: string; rationale: string }[] } {
  const want = new Set(terms(instruction));
  const scored = addinSentences(text).map(([s, e], i) => {
    const sentence = text.slice(s, e);
    const words = terms(sentence);
    const hits = words.filter((w) => want.has(w)).length;
    const rewrite = plainEnglishRewrite(sentence);
    const rule = rules.find((r) => overlap(r.title, sentence) >= 0.5) ?? null;
    return { i, sentence, hits, rewrite, rule, score: hits * 2 + (rewrite ? 1 : 0) + (rule ? 2 : 0) };
  }).filter((x) => x.sentence.length >= 20);
  const picked = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 3);
  if (!picked.length && scored[0]) picked.push(scored[0]);
  const short = instruction.length > 80 ? instruction.slice(0, 77) + '…' : instruction;
  return {
    suggestions: picked.sort((a, b) => a.i - b.i).map((x) => {
      const replacement = x.rewrite?.text
        ?? (/[.!?]$/.test(x.sentence) ? x.sentence.replace(/[.!?]$/, ', subject to applicable law.') : `${x.sentence} (subject to applicable law)`);
      const why = x.rule
        ? `Brings the clause closer to the playbook position on "${x.rule.title}".`
        : x.rewrite ? `Plain-English edit (${x.rewrite.note}).` : 'Qualifies the obligation.';
      return { original: x.sentence, replacement, rationale: `${MOCK}${why} Requested: "${short}".` };
    }),
  };
}

// ───────────────────────── Mock: email summary ─────────────────────────

const JUDGMENT_FLAGS: Array<[RegExp, string]> = [
  [/\b(urgent|asap|as soon as possible|deadline|by (?:monday|tuesday|wednesday|thursday|friday|tomorrow|end of (?:day|week)|cob|eod))\b/i, 'Sets a deadline or asks for urgent action'],
  [/\b(liabilit(?:y|ies)|indemn\w*|uncapped|damages)\b/i, 'Raises liability, indemnity or damages terms'],
  [/\b(litigation|lawsuit|claim|dispute|court|tribunal|arbitration|subpoena)\b/i, 'Mentions a dispute, claim or proceedings'],
  [/\b(settle(?:ment)?|without prejudice)\b/i, 'Concerns a settlement or without-prejudice position'],
  [/\b(terminat\w+|breach\w*|default)\b/i, 'Mentions termination, breach or default'],
  [/\b(confidential|privileged|attorney[- ]client)\b/i, 'Contains confidential or privileged material'],
  [/\b(sign|signature|execute|binding|approve|approval)\b/i, 'Asks for a signature, approval or binding commitment'],
  [/(\$|€|£)\s?\d|\b(price|fees?|payment|invoice|penalt(?:y|ies))\b/i, 'Involves money, fees or payment terms'],
];
const ACTION_RE = /\b(please|could you|can you|would you|kindly|need you to|let me know|let us know|confirm|send (?:me|us)|review and)\b|\?$/i;

/** Body text without quoted replies (">" lines) and with whitespace tidied. */
export function emailMainText(body: string): string {
  return body.split(/\r?\n/).filter((l) => !/^\s*>/.test(l)).join('\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

export function judgmentReasons(text: string): string[] {
  return JUDGMENT_FLAGS.filter(([re]) => re.test(text)).map(([, r]) => r);
}

export function senderName(from: string): string {
  const name = from.replace(/<[^>]*>/g, '').replace(/["']/g, '').trim();
  const first = (name || from.split('@')[0] || '').split(/[\s,]+/).filter(Boolean)[0] ?? '';
  return first ? first[0]!.toUpperCase() + first.slice(1) : 'there';
}

export function mockAddinEmailSummary(email: AddinEmailInput): AddinEmailSummaryDTO {
  const text = emailMainText(email.body);
  const sentences = addinSentences(text).map(([s, e]) => text.slice(s, e).trim()).filter((s) => s.length >= 8);
  const subject = email.subject.trim() || '(no subject)';
  const first = sentences[0] ?? 'The message has no body text.';
  const subjectTerms = new Set(terms(subject));
  const keyPoints = sentences
    .map((s, i) => ({ s, i, score: terms(s).filter((t) => subjectTerms.has(t)).length + (/\d/.test(s) ? 1 : 0) }))
    .sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 4).sort((a, b) => a.i - b.i).map((x) => x.s.slice(0, 300));
  const actionItems = sentences.filter((s) => ACTION_RE.test(s)).slice(0, 5).map((s) => s.slice(0, 300));
  const reasons = judgmentReasons(`${subject}\n${text}`);
  return {
    summary: `${MOCK}${email.from ? `${email.from.replace(/<[^>]*>/g, '').trim() || email.from} writes` : 'This email is'} about "${subject}". ${first}`.slice(0, 600),
    keyPoints,
    actionItems,
    needsJudgment: reasons.length > 0,
    judgmentReasons: reasons,
  };
}

// ───────────────────────── Mock: reply draft ─────────────────────────

export interface MockReplyPassage { index: number; label: string; text: string }

export function mockAddinReply(email: AddinEmailInput, instruction: string | null | undefined, passages: MockReplyPassage[]): string {
  const subject = email.subject.trim() || 'your message';
  const main = emailMainText(email.body);
  const asks = addinSentences(main).map(([s, e]) => main.slice(s, e)).filter((s) => ACTION_RE.test(s)).slice(0, 2);
  const topic = `${email.subject} ${instruction ?? ''} ${main.slice(0, 2000)}`;
  const lines = [
    `${MOCK}Draft for review. Check every statement and fill in the bracketed placeholders before sending.`,
    '',
    `Dear ${senderName(email.from)},`,
    '',
    `Thank you for your email about "${subject}".`,
  ];
  if (instruction?.trim()) lines.push('', `[Your instruction: ${instruction.trim().slice(0, 300)}]`);
  for (const p of passages.slice(0, 2)) {
    // The passage sentence closest to the email (skipping headings in capitals).
    const spans = addinSentences(p.text).filter(([s, e]) => /[a-z]/.test(p.text.slice(s, e)));
    const best = spans.map(([s, e]) => ({ s, e, score: overlap(p.text.slice(s, e), topic) }))
      .sort((a, b) => b.score - a.score || a.s - b.s)[0];
    const sentence = (best ? p.text.slice(best.s, best.e) : p.text.slice(0, 200)).trim().slice(0, 300);
    lines.push('', `Our records (${p.label}) state: "${sentence}" [[c:${p.index}]]`);
  }
  if (asks.length) lines.push('', `On your request ("${asks[0]!.trim().slice(0, 200)}"), I will come back to you by [date].`);
  lines.push('', 'Kind regards,', '[Your name]');
  return lines.join('\n');
}

// ───────────────────────── Citation quote repair ─────────────────────────

/**
 * Keep each file citation's quote an exact substring of the stored file text (SourcePanel and Word
 * search highlight by exact match). Near matches are repaired to the exact span; citations that cannot
 * be anchored are dropped (their markers should be removed from the text).
 */
export function repairAddinCitationQuotes(citations: Citation[], fileTexts: Map<string, string | null>): { citations: Citation[]; dropped: number[] } {
  const out: Citation[] = [];
  const dropped: number[] = [];
  for (const c of citations) {
    if (c.target.kind !== 'file') { out.push(c); continue; }
    const text = fileTexts.get(c.target.fileId);
    if (!text) { dropped.push(c.index); continue; }
    if (c.quote && text.includes(c.quote)) { out.push(c); continue; }
    const hit = c.quote ? findExact(text, c.quote) : null;
    if (hit) { out.push({ ...c, quote: text.slice(hit.start, hit.end) }); continue; }
    dropped.push(c.index);
  }
  return { citations: out, dropped };
}

/** Remove the [[c:n]] markers of dropped citations. */
export function removeMarkers(text: string, indices: number[]): string {
  if (!indices.length) return text;
  const set = new Set(indices);
  return text.replace(/\s?\[\[c:(\d+)\]\]/g, (m, n: string) => (set.has(Number(n)) ? '' : m));
}

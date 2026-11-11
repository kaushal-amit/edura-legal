/**
 * Text helpers for chronology extraction: quote validation against the file text, mapping a quote to
 * the chunk that holds it, description similarity, and name heuristics for the mock extractor.
 * Pure functions (unit-tested).
 */
import { findExact } from '../contracts/heuristics.js';
import { terms } from '../citations.js';

export { findExact as findChronologyText };

export interface QuoteMatch { quote: string; start: number; end: number }

/**
 * Validates a model quote: it must be (after whitespace/quote-mark tolerant matching) a span of the
 * window, or failing that of the full text. Returns the verbatim span of the FULL text with offsets,
 * or null when the quote cannot be found (the fact is then dropped: never invent a quote).
 */
export function validateChronologyQuote(fullText: string, quote: string, window?: { start: number; text: string }): QuoteMatch | null {
  const q = (quote ?? '').replace(/\s?\[\[c:\d+\]\]/g, '').trim().replace(/^["“'‘]+|["”'’]+$/g, '').trim();
  if (q.length < 8) return null;
  if (window) {
    const hit = findExact(window.text, q);
    if (hit) {
      const start = window.start + hit.start;
      const end = window.start + hit.end;
      const span = fullText.slice(start, end);
      if (span === window.text.slice(hit.start, hit.end)) return { quote: span, start, end };
    }
  }
  const hit = findExact(fullText, q);
  if (!hit) return null;
  return { quote: fullText.slice(hit.start, hit.end), start: hit.start, end: hit.end };
}

export interface ChunkSpan { id: string; charStart: number; charEnd: number; page: number | null; section?: string | null }

/** The chunk that fully contains [start, end), else the one containing `start`, else the nearest before it. */
export function chunkForSpan<T extends ChunkSpan>(chunks: T[], start: number, end: number): T | null {
  let containing: T | null = null;
  let atStart: T | null = null;
  let before: T | null = null;
  for (const c of chunks) {
    if (c.charStart <= start && end <= c.charEnd) {
      // Prefer the tightest chunk (overlapping chunks).
      if (!containing || c.charEnd - c.charStart < containing.charEnd - containing.charStart) containing = c;
    }
    if (!atStart && c.charStart <= start && start < c.charEnd) atStart = c;
    if (c.charStart <= start && (!before || c.charStart > before.charStart)) before = c;
  }
  return containing ?? atStart ?? before ?? chunks[0] ?? null;
}

/** Page of a char offset from the parsed page ranges. */
export function pageForOffset(pages: { page: number; charStart: number; charEnd: number }[], pos: number): number | null {
  let best: number | null = null;
  for (const p of pages) {
    if (pos >= p.charStart && pos < p.charEnd) return p.page;
    if (p.charStart <= pos) best = p.page;
  }
  return best;
}

/** Text windows of at most `size` chars, overlapping by `overlap`, cut at paragraph or sentence ends when possible. */
export function chronologyWindows(text: string, size = 30_000, overlap = 1_500): { start: number; text: string }[] {
  if (text.length <= size) return text.trim() ? [{ start: 0, text }] : [];
  const out: { start: number; text: string }[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const slice = text.slice(start, end);
      const para = slice.lastIndexOf('\n\n');
      const sent = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('.\n'));
      const cut = para > size * 0.6 ? para : sent > size * 0.6 ? sent + 1 : -1;
      if (cut > 0) end = start + cut;
    }
    out.push({ start, text: text.slice(start, end) });
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return out;
}

/** Content terms of a description (markers, punctuation and stop words removed). */
export function descriptionTerms(s: string): Set<string> {
  return new Set(terms(s.replace(/^\(mock\)\s*/, '')).filter((t) => t !== 'mock'));
}

/** Jaccard similarity of two descriptions' content terms, or containment when one is much shorter. */
export function descriptionSimilarity(a: string, b: string): number {
  const A = descriptionTerms(a);
  const B = descriptionTerms(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const jaccard = inter / (A.size + B.size - inter);
  const containment = inter / Math.min(A.size, B.size);
  return Math.max(jaccard, containment * 0.85);
}

// ───────────────────────── Names ─────────────────────────

const ORG_SUFFIX = /\b(?:inc|incorporated|llc|llp|lp|ltd|limited|corp|corporation|co|company|plc|gmbh|ag|sa|sas|bv|nv|pty|group|holdings)\b\.?/gi;
const TITLES = /^(?:mr|mrs|ms|miss|dr|prof|sir|dame|lord|lady|judge|justice)\.?\s+/i;

/** Lower-case key for a name: titles, corporate suffixes and punctuation removed. */
export function normalizeEntityName(name: string): string {
  return name.trim().replace(TITLES, '').replace(ORG_SUFFIX, ' ').toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

const NOT_NAMES = new Set([
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'the', 'this', 'that', 'on', 'in', 'at', 'by', 'for', 'and', 'or', 'of', 'to', 'from', 'with', 'after', 'before', 'during',
  'agreement', 'contract', 'section', 'clause', 'schedule', 'exhibit', 'article', 'notice', 'board', 'company', 'customer',
  'supplier', 'claimant', 'respondent', 'defendant', 'plaintiff', 'party', 'parties', 'email', 'letter', 'memo', 'minutes',
  'invoice', 'payment', 'meeting', 'call', 'report', 'subject', 're', 'dear', 'regards', 'yours', 'chief', 'officer', 'director',
  'counsel', 'general', 'financial', 'executive', 'operating', 'technology', 'vice', 'president', 'head', 'senior', 'legal',
  'mr', 'mrs', 'ms', 'dr', 'prof', 'later', 'then', 'when', 'while', 'also', 'however', 'following', 'next', 'last', 'first',
  'master', 'services', 'service', 'statement', 'witness', 'terms', 'conditions', 'order', 'purchase', 'framework', 'court', 'high',
]);

const ORG_RE = /\b((?:[A-Z][\w&'’-]*\s+){0,4}[A-Z][\w&'’-]*),?\s+(Inc\.?|LLC|LLP|L\.P\.|Ltd\.?|Limited|Corp\.?|Corporation|plc|PLC|GmbH|AG|S\.A\.|B\.V\.|Pty Ltd|Holdings|Group)(?![\w])/g;
const PERSON_RE = /\b(?:(?:Mr|Mrs|Ms|Dr|Prof)\.?\s+)?([A-Z][a-z]+(?:[-'’][A-Z][a-z]+)?)\s+([A-Z]\.\s+)?([A-Z][a-z]+(?:[-'’][A-Z][a-z]+)?)\b/g;
const TITLED_RE = /\b(Mr|Mrs|Ms|Dr|Prof)\.?\s+([A-Z][a-z]+(?:[-'’][A-Z][a-z]+)?)\b/g;

/** Organisations named with a corporate suffix ("Northwind Analytics Inc."). */
export function detectOrganizations(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(ORG_RE)) {
    let words = m[1]!.trim().split(/\s+/);
    while (words.length && NOT_NAMES.has(words[0]!.toLowerCase())) words = words.slice(1);
    if (!words.length) continue;
    const name = `${words.join(' ')} ${m[2]!.trim()}`.replace(/\s+/g, ' ');
    if (!out.some((o) => normalizeEntityName(o) === normalizeEntityName(name))) out.push(name);
  }
  return out;
}

/** People named as "First Last" or "Ms Last" (heuristic; months, roles and organisation words excluded). */
export function detectPeople(text: string, orgs: string[] = detectOrganizations(text)): string[] {
  const orgWords = new Set(orgs.flatMap((o) => o.toLowerCase().split(/\s+/)));
  const out: string[] = [];
  const add = (name: string) => {
    const key = normalizeEntityName(name);
    if (!key || out.some((o) => normalizeEntityName(o) === key)) return;
    out.push(name);
  };
  for (const m of text.matchAll(PERSON_RE)) {
    const first = m[1]!; const last = m[3]!;
    if (NOT_NAMES.has(first.toLowerCase()) || NOT_NAMES.has(last.toLowerCase())) continue;
    if (orgWords.has(first.toLowerCase()) || orgWords.has(last.toLowerCase())) continue;
    add(`${first} ${m[2] ? m[2].trim() + ' ' : ''}${last}`);
  }
  for (const m of text.matchAll(TITLED_RE)) {
    const last = m[2]!;
    if (NOT_NAMES.has(last.toLowerCase()) || orgWords.has(last.toLowerCase())) continue;
    // "Ms Patel" is the same person as an already-found "Priya Patel".
    if (out.some((o) => o.split(/\s+/).pop() === last)) continue;
    add(`${m[1]} ${last}`);
  }
  return out;
}

/** Strip citation markers and collapse whitespace. */
export function cleanChronologyText(s: string, max = 4000): string {
  return s.replace(/\s?\[\[c:\d+\]\]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

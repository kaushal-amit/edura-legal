/**
 * Locate where a citing opinion refers to the cited case, and cut the passage around it. Passages are exact
 * substrings of the citing opinion's text (they are shown as evidence and must not be paraphrased).
 */
import { canonicalReporter } from './extract.js';

export interface CitedCaseRef {
  caseName: string;
  caseNameShort?: string | null;
  /** "550 U.S. 544" strings (parallel citations). */
  citations: string[];
}

export interface ReferencePassage {
  passage: string;
  start: number;
  /** The sentences of the passage that mention the cited case (for the keyword fallback). */
  focus: string;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Names too generic to locate a case by ("United States v. X" is found by its citation). */
const GENERIC = new Set(['united', 'states', 'united states', 'state', 'people', 'commonwealth', 'in re', 'ex parte', 'matter', 'city', 'county', 'doe', 'smith', 'john']);

/** Regexes that find a reference: "550 U.S." (covers full and pin cites "550 U.S. at 570"), then the short name. */
export function referencePatterns(ref: CitedCaseRef): { re: RegExp; weight: number }[] {
  const out: { re: RegExp; weight: number }[] = [];
  for (const c of ref.citations) {
    const m = /^(\d{1,4})\s+(.+?)\s+(\d{1,5})$/.exec(c.trim());
    if (!m) continue;
    const reporter = canonicalReporter(m[2]!).replace(/\.(?=\d)/g, '. ').split(/\s+/).map(escapeRe).join('\\s*');
    out.push({ re: new RegExp(`(?<![\\w.])${m[1]}\\s+${reporter}(?![\\w])`, 'g'), weight: 3 });
  }
  const names = new Set<string>();
  const short = ref.caseNameShort?.trim();
  if (short) names.add(short);
  const first = ref.caseName.split(/\s+v\.?\s+/i);
  if (first.length === 2) { names.add(first[0]!.trim()); names.add(first[1]!.replace(/,.*$/, '').trim()); }
  for (const n of names) {
    const clean = n.replace(/[,.]+$/, '').trim();
    if (clean.length < 4 || GENERIC.has(clean.toLowerCase())) continue;
    // A name like "Bell Atlantic Corp." is also found by its distinctive first word only when that word is long.
    out.push({ re: new RegExp(`\\b${escapeRe(clean)}\\b`, 'g'), weight: 2 });
  }
  return out;
}

/** Sentence spans [start, end) of `text` (simple: ., ?, ! or a blank line; ignores "v." and reporter dots well enough). */
export function sentenceBounds(text: string): [number, number][] {
  const spans: [number, number][] = [];
  let s = 0;
  const re = /(?<!\b(?:v|U\.S|S|Ct|F|Supp|Ed|App|Cir|No|Inc|Corp|Co|Ltd|L|Cal|N\.Y|Mr|Ms|Dr|Jr|al|e\.g|i\.e|cf|Id|id|at|See|see))[.!?]["'”’)]*\s+(?=[A-Z("“])|\n\s*\n/g;
  for (const m of text.matchAll(re)) {
    const e = m.index! + m[0].length;
    if (e - s > 0) spans.push([s, e]);
    s = e;
  }
  if (s < text.length) spans.push([s, text.length]);
  return spans;
}

export const TREATMENT_SIGNALS = /overrul|abrogat|disapprov|no longer good law|criticiz|declin\w* to follow|disagree|wrongly decided|call\w* into (?:question|doubt)|questionable|limit\w* (?:to|its holding)|confine\w* to|distinguish|inapposite|unlike|follow|reaffirm|adopt|rel(?:y|ied|ies) on/i;

/**
 * The passage of `citingText` that refers to the cited case: the sentence with the reference plus one
 * sentence on each side (capped at `maxLen`). Prefers citation hits over name hits, and sentences with a
 * treatment signal ("distinguish", "overruled"). Null when the case is not found in the text.
 */
export function findReferencePassage(citingText: string, ref: CitedCaseRef, maxLen = 1200): ReferencePassage | null {
  if (!citingText.trim()) return null;
  const hits: { at: number; weight: number }[] = [];
  for (const p of referencePatterns(ref)) for (const m of citingText.matchAll(p.re)) hits.push({ at: m.index!, weight: p.weight });
  if (!hits.length) return null;
  const spans = sentenceBounds(citingText);
  const sentenceOf = (at: number) => Math.max(0, spans.findIndex(([s, e]) => at >= s && at < e));
  const refSentences = new Set(hits.map((h) => sentenceOf(h.at)));
  let best = -1; let bestScore = -1;
  for (const h of hits) {
    const i = sentenceOf(h.at);
    const [s, e] = spans[i]!;
    const neighbourhood = citingText.slice(spans[Math.max(0, i - 1)]![0], spans[Math.min(spans.length - 1, i + 1)]![1]);
    const score = h.weight + (TREATMENT_SIGNALS.test(citingText.slice(s, e)) ? 4 : 0) + (TREATMENT_SIGNALS.test(neighbourhood) ? 1 : 0);
    if (score > bestScore) { bestScore = score; best = i; }
  }
  const from = Math.max(0, best - 1);
  const to = Math.min(spans.length - 1, best + 1);
  let start = spans[from]![0];
  let end = spans[to]![1];
  if (end - start > maxLen) {
    // Keep the reference sentence; trim the neighbours.
    const [s, e] = spans[best]!;
    const room = Math.max(0, maxLen - (e - s));
    start = Math.max(spans[from]![0], s - Math.floor(room / 2));
    end = Math.min(spans[to]![1], e + Math.ceil(room / 2));
    if (end - start > maxLen) { start = s; end = Math.min(e, s + maxLen); }
  }
  while (start < end && /\s/.test(citingText[start]!)) start++;
  while (end > start && /\s/.test(citingText[end - 1]!)) end--;
  const focus = [...refSentences].filter((i) => i >= from && i <= to).sort((a, b) => a - b)
    .map((i) => citingText.slice(Math.max(spans[i]![0], start), Math.min(spans[i]![1], end)).trim()).filter(Boolean).join(' ');
  return { passage: citingText.slice(start, end), start, focus: focus || citingText.slice(start, end) };
}

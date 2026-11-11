import type { WatchRelevance } from '@edura/shared';

// Phase 2 — Watch: deterministic keyword relevance. Used for the mock LLM reply and as a fallback.

const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'their', 'these', 'those', 'about', 'into', 'over', 'under',
  'also', 'more', 'will', 'have', 'has', 'been', 'such', 'other', 'some', 'new', 'any', 'its', 'our', 'your', 'via',
  'are', 'was', 'were', 'not', 'but', 'all', 'can', 'may', 'who', 'what', 'when', 'where', 'which', 'how', 'they',
  'them', 'than', 'then', 'there', 'today', 'press', 'release', 'announces', 'announced', 'announce', 'rule', 'rules',
  'document', 'notice', 'agency', 'agencies', 'department', 'federal', 'commission', 'affecting', 'including',
  'between', 'within', 'without', 'per', 'use', 'used', 'using', 'make', 'makes', 'made', 'take', 'takes', 'taken',
  'news', 'update', 'updates', 'following', 'related', 'relating', 'regarding', 'interest', 'interests', 'matters',
]);

/** Lower-cased content terms (length >= 3, stop words removed, trailing plural 's' dropped). */
export function watchTerms(s: string): string[] {
  const words = s.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/[\s-]+/).filter((w) => w.length >= 3 && !STOP.has(w));
  const out = new Set<string>();
  for (const w of words) out.add(w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
  return [...out];
}

export interface KeywordRelevance {
  relevance: WatchRelevance | 'none';
  overlap: string[];
  rationale: string;
}

/**
 * Keyword-overlap relevance: 3+ shared terms => high, 2 => medium, 1 => low, 0 => none.
 * The rationale names the shared terms, so the mock output is traceable to the real inputs.
 */
export function keywordRelevance(profileText: string, itemText: string): KeywordRelevance {
  const profile = new Set(watchTerms(profileText));
  const overlap = watchTerms(itemText).filter((t) => profile.has(t));
  const n = overlap.length;
  const relevance: KeywordRelevance['relevance'] = n >= 3 ? 'high' : n === 2 ? 'medium' : n === 1 ? 'low' : 'none';
  const rationale = n === 0
    ? '(mock) No meaningful term overlap with the profile.'
    : `(mock) Shares ${n} key term${n === 1 ? '' : 's'} with the profile: ${overlap.slice(0, 6).join(', ')}.`;
  return { relevance, overlap, rationale };
}

/** Lead of a text: whole sentences where possible, otherwise a word-bounded cut. Used for mock output and prompts. */
export function leadText(s: string, max = 320): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const at = cut.lastIndexOf('. ');
  if (at >= Math.min(60, Math.floor(max / 2))) return cut.slice(0, at + 1);
  return cut.replace(/\s+\S*$/, '') + '…';
}

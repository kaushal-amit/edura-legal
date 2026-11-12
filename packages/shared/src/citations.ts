/**
 * A citation always anchors to something actually retrieved during the run.
 * The model emits markers like [[c:3]] in text; `index` is that number (1-based, per message).
 */
export type CitationTarget =
  | { kind: 'file'; fileId: string; fileName: string; chunkId: string; page?: number | null }
  | { kind: 'source'; sourceId: string; title: string; url: string; snippetId: string };

export type VerificationState = 'verified' | 'partial' | 'unsupported' | 'unchecked';

export interface Citation {
  index: number;
  target: CitationTarget;
  /** Exact supporting passage text (from the chunk/snippet) used for highlighting. */
  quote: string;
  verification: VerificationState;
  /** Each statement that cites this source, with its own verdict (in the order they appear). Absent before verification. */
  checks?: { claim: string; verification: VerificationState }[];
}

export const CITATION_MARKER_RE = /\[\[c:(\d+)\]\]/g;

/**
 * Number a message's citations 1..n in order of first appearance in its text(s). The registry numbers sources in
 * the order they were retrieved, so a four-source answer can otherwise read 6, 7, 5, 8. Markers in every text are
 * rewritten with the same mapping, so chips, the source list and exports stay consistent. Citations the text never
 * cites keep their relative order after the cited ones; markers without a citation are dropped (they render as
 * nothing anyway, and keeping them could collide with a new number).
 */
export function renumberCitations(texts: string[], citations: Citation[]): { texts: string[]; citations: Citation[] } {
  const known = new Set(citations.map((c) => c.index));
  const order: number[] = [];
  const seen = new Set<number>();
  for (const text of texts) {
    for (const m of text.matchAll(/\[\[c:(\d+)\]\]/g)) {
      const n = Number(m[1]);
      if (known.has(n) && !seen.has(n)) { seen.add(n); order.push(n); }
    }
  }
  for (const c of [...citations].sort((a, b) => a.index - b.index)) {
    if (!seen.has(c.index)) { seen.add(c.index); order.push(c.index); }
  }
  const map = new Map(order.map((old, i) => [old, i + 1]));
  const rewrite = (s: string) => s.replace(/\[\[c:(\d+)\]\]/g, (_m, n: string) => {
    const next = map.get(Number(n));
    return next === undefined ? '' : `[[c:${next}]]`;
  });
  return {
    texts: texts.map(rewrite),
    citations: citations.map((c) => ({ ...c, index: map.get(c.index) ?? c.index })).sort((a, b) => a.index - b.index),
  };
}

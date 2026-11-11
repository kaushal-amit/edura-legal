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

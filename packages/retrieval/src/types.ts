/** A page (or slide) of a parsed document, as a character range of the final extracted text. */
export interface ParsedPage {
  page: number;
  charStart: number;
  charEnd: number;
}

export interface ParsedDocument {
  text: string;
  pages: ParsedPage[];
  metadata: Record<string, unknown>;
}

/** A chunk before embedding. `text` is always text.slice(charStart, charEnd) of the source text. */
export interface ChunkDraft {
  ordinal: number;
  text: string;
  section: string | null;
  page: number | null;
  charStart: number;
  charEnd: number;
  tokenCount: number;
}

export interface RetrievedChunk {
  chunkId: string;
  fileId: string;
  fileName: string;
  projectId: string | null;
  page: number | null;
  section: string | null;
  text: string;
  score: number;
}

import type { Citation, CitationTarget, VerificationState } from '@edura/shared';

/** Something retrieved during the current run that the model is allowed to cite as [[c:index]]. */
export interface CitableItem {
  index: number;
  target: CitationTarget;
  /** Full text of the chunk / snippet (used for quote extraction and verification). */
  text: string;
  /** Short human label, e.g. "MSA.pdf, p. 4 — 12.3 Change of Control". */
  label: string;
}

export interface ChunkLike {
  chunkId: string;
  fileId: string;
  fileName: string;
  page: number | null;
  section: string | null;
  text: string;
}

export interface SnippetLike {
  snippetId: string;
  sourceId: string;
  title: string;
  url: string;
  text: string;
  citation?: string;
}

/** Per-run registry of citable items. Indices are 1-based and stable for the whole run. */
export class CitationRegistry {
  private items = new Map<number, CitableItem>();
  private keys = new Map<string, number>();
  private next = 1;

  constructor(initial: CitableItem[] = []) {
    for (const it of initial) this.restore(it);
  }

  private keyOf(t: CitationTarget): string {
    return t.kind === 'file' ? `f:${t.chunkId}` : `s:${t.snippetId}`;
  }

  /** Re-insert a previously serialized item, keeping its index. */
  restore(item: CitableItem): void {
    this.items.set(item.index, item);
    this.keys.set(this.keyOf(item.target), item.index);
    this.next = Math.max(this.next, item.index + 1);
  }

  addChunk(c: ChunkLike): CitableItem {
    const key = `f:${c.chunkId}`;
    const existing = this.keys.get(key);
    if (existing) return this.items.get(existing)!;
    const label = [c.fileName, c.page ? `p. ${c.page}` : null].filter(Boolean).join(', ') + (c.section ? ` — ${c.section}` : '');
    const item: CitableItem = {
      index: this.next++,
      target: { kind: 'file', fileId: c.fileId, fileName: c.fileName, chunkId: c.chunkId, page: c.page },
      text: c.text,
      label,
    };
    this.restore(item);
    return item;
  }

  addSnippet(s: SnippetLike): CitableItem {
    const key = `s:${s.snippetId}`;
    const existing = this.keys.get(key);
    if (existing) return this.items.get(existing)!;
    const item: CitableItem = {
      index: this.next++,
      target: { kind: 'source', sourceId: s.sourceId, title: s.title, url: s.url, snippetId: s.snippetId },
      text: s.text,
      label: s.citation ? `${s.title} (${s.citation})` : s.title,
    };
    this.restore(item);
    return item;
  }

  /** Register an existing citation (e.g. from a grid cell) as citable again. */
  addTarget(target: CitationTarget, text: string): CitableItem {
    const key = this.keyOf(target);
    const existing = this.keys.get(key);
    if (existing) return this.items.get(existing)!;
    const label = target.kind === 'file'
      ? [target.fileName, target.page ? `p. ${target.page}` : null].filter(Boolean).join(', ')
      : target.title;
    const item: CitableItem = { index: this.next++, target, text, label };
    this.restore(item);
    return item;
  }

  has(index: number): boolean { return this.items.has(index); }
  get(index: number): CitableItem | undefined { return this.items.get(index); }
  all(): CitableItem[] { return [...this.items.values()].sort((a, b) => a.index - b.index); }
  get size(): number { return this.items.size; }
  toJSON(): CitableItem[] { return this.all(); }
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/\n/g, ' ');
}

/** Render a citable item for inclusion in a tool result / prompt. */
export function formatCitable(item: CitableItem, maxChars = 2500): string {
  const body = item.text.length > maxChars ? item.text.slice(0, maxChars) + ' …' : item.text;
  const extra = item.target.kind === 'file' ? ` fileId="${item.target.fileId}"` : ` url="${escapeAttr(item.target.url)}"`;
  return `<source cite="c:${item.index}" title="${escapeAttr(item.label)}"${extra}>\n${body}\n</source>`;
}

/** Parse <source cite="c:n" title="..."> blocks back out of text (used by the mock provider and tests). */
export function parseCitables(text: string): { index: number; title: string; text: string }[] {
  const out: { index: number; title: string; text: string }[] = [];
  const re = /<source cite="c:(\d+)" title="([^"]*)"[^>]*>\n([\s\S]*?)\n<\/source>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    out.push({ index: Number(m[1]), title: m[2]!.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&'), text: m[3]! });
  }
  return out;
}

const MARKER_RE = /\[\[c:(\d+)\]\]/g;

export function stripMarkers(text: string): string {
  return text.replace(/\s?\[\[c:\d+\]\]/g, '');
}

export function markerIndices(text: string): number[] {
  const seen: number[] = [];
  for (const m of text.matchAll(MARKER_RE)) {
    const n = Number(m[1]);
    if (!seen.includes(n)) seen.push(n);
  }
  return seen;
}

/** Remove markers that do not point at a registered item; normalise "[[c:1,2]]"-style variants first. */
export function sanitizeMarkers(text: string, isValid: (n: number) => boolean): string {
  const normalised = text.replace(/\[\[c:(\d+(?:\s*,\s*(?:c:)?\d+)+)\]\]/g, (_m, list: string) =>
    list.split(',').map((x) => `[[c:${x.replace(/c:/, '').trim()}]]`).join(''));
  return normalised.replace(/\s?\[\[c:(\d+)\]\]/g, (m, n: string) => (isValid(Number(n)) ? m : ''));
}

/**
 * Streaming filter: passes text through, holding back a possible partial marker at the end of a delta,
 * and dropping complete markers that point at nothing.
 */
export class MarkerStreamFilter {
  private buf = '';
  constructor(private isValid: (n: number) => boolean) {}

  push(delta: string): string {
    this.buf += delta;
    // Hold back from the last '[' if it could be the start of an unfinished marker.
    const lastOpen = this.buf.lastIndexOf('[');
    let emitUpTo = this.buf.length;
    if (lastOpen >= 0) {
      const tail = this.buf.slice(lastOpen > 0 && this.buf[lastOpen - 1] === '[' ? lastOpen - 1 : lastOpen);
      if (/^\[\[?(c(:\d*(,\s*(c:)?\d*)*\]?)?)?$/.test(tail)) {
        emitUpTo = this.buf.length - tail.length;
        // Also hold the whitespace before it, so a dropped marker doesn't leave a double space.
        while (emitUpTo > 0 && /[ 	]/.test(this.buf[emitUpTo - 1]!)) emitUpTo--;
      }
    }
    const ready = this.buf.slice(0, emitUpTo);
    this.buf = this.buf.slice(emitUpTo);
    return sanitizeMarkers(ready, this.isValid);
  }

  flush(): string {
    const rest = sanitizeMarkers(this.buf, this.isValid);
    this.buf = '';
    return rest;
  }
}

// ───────────────────────── Quote extraction ─────────────────────────

const STOP = new Set(('a an the and or of to in on for with by at from as is are was were be been being this that these those it its ' +
  'which who whom whose shall will may must can could would should not no any all such other than then there their they them he she his her ' +
  'we our you your i if under per into upon about').split(' '));

export function terms(s: string): string[] {
  return s.toLowerCase().replace(/\[\[c:\d+\]\]/g, ' ').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/** Fraction of the claim's content terms that appear in the passage. */
export function overlap(claim: string, passage: string): number {
  const c = new Set(terms(claim));
  if (c.size === 0) return 0;
  const p = new Set(terms(passage));
  let hit = 0;
  for (const t of c) if (p.has(t) || (t.length > 4 && [...p].some((x) => x.startsWith(t.slice(0, 5))))) hit++;
  return hit / c.size;
}

/** Sentence spans of `text` as [start, end) offsets into the original string. */
export function sentenceSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  const re = /[^.!?;\n]+(?:[.!?;]+|\n|$)/g;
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

/** Pick the passage of `source` (an exact substring) that best supports `claim`. */
export function bestQuote(claim: string, source: string, maxLen = 400): string {
  const spans = sentenceSpans(source);
  if (spans.length === 0) return source.slice(0, maxLen).trim();
  let best = 0; let bestScore = -1;
  spans.forEach(([s, e], i) => {
    const score = overlap(claim, source.slice(s, e));
    if (score > bestScore) { bestScore = score; best = i; }
  });
  let [s, e] = spans[best]!;
  // Extend short sentences with their neighbour for context.
  if (e - s < 80 && spans[best + 1]) e = spans[best + 1]![1];
  if (e - s > maxLen) e = s + maxLen;
  return source.slice(s, e).trim();
}

/** The sentence (markers removed) that precedes / contains the given marker occurrence. */
export function claimAround(text: string, markerPos: number): string {
  let start = markerPos;
  while (start > 0) {
    const ch = text[start - 1]!;
    if (ch === '\n' || ((ch === '.' || ch === '!' || ch === '?') && /\s/.test(text[start] ?? ' ') && start < markerPos - 1)) break;
    start--;
  }
  let end = markerPos;
  // include trailing markers / punctuation directly after
  const after = text.slice(markerPos).match(/^(?:\[\[c:\d+\]\]|[ 	,;])*[.!?]?/);
  end += after ? after[0].length : 0;
  const claim = stripMarkers(text.slice(start, end)).replace(/^[\s>*\-#\d.)]+/, '').trim();
  // A terse list item ("- MSA-1001 [[c:3]]") means nothing alone: what it asserts is in the
  // lead-in line above the list ("Terminate within 60 days of a Change of Control:").
  // Terse = almost no real words, e.g. "MSA-1001" or "MSA-1000, 1003, 1006" (identifiers only).
  if (terms(claim).filter((t) => /^\p{L}{3,}$/u.test(t) && t !== 'msa').length < 3) {
    const leadIn = listLeadIn(text, start);
    if (leadIn) return `${leadIn} ${claim}`.trim();
  }
  return claim;
}

/** List items and markdown table rows: lines whose meaning comes from the heading / lead-in above them. */
const STRUCTURED_LINE_RE = /^\s*(?:[-*+]\s|\d+[.)]\s|\|)/;

/** The nearest prose line or heading above the line at `lineStart`, skipping list items and table rows. */
function listLeadIn(text: string, lineStart: number): string | null {
  const lineBegin = text.lastIndexOf('\n', lineStart - 1) + 1;
  const before = text.slice(0, lineBegin).split('\n');
  for (let i = before.length - 1, seen = 0; i >= 0 && seen < 200; i--, seen++) {
    const line = before[i]!;
    if (!line.trim()) continue; // tolerate blank lines between lead-in and list
    if (STRUCTURED_LINE_RE.test(line)) continue; // other items, table header and |---| separator
    const lead = stripMarkers(line).replace(/^[\s>#]+/, '').replace(/\*\*|__/g, '')
      // Aggregate counts ("(16 agreements)") describe the whole list; no single source can support them.
      .replace(/\s*\(\s*\d+(?:\s+[\p{L}-]+)?\s*\)/gu, '')
      .replace(/[:\s]+$/, '').trim();
    return lead || null;
  }
  return null;
}

export interface CitationBuild {
  text: string;
  citations: Citation[];
  /** For each citation index, the claims (sentences) that cite it. */
  claims: Map<number, string[]>;
}

/**
 * Post-processor: strips markers that point at nothing, maps the rest to Citation objects
 * (target + exact quote from the cited passage). Verification state starts as 'unchecked'.
 */
export function buildCitations(rawText: string, registry: CitationRegistry): CitationBuild {
  const text = sanitizeMarkers(rawText, (n) => registry.has(n));
  const claims = new Map<number, string[]>();
  for (const m of text.matchAll(MARKER_RE)) {
    const n = Number(m[1]);
    const claim = claimAround(text, m.index!);
    const list = claims.get(n) ?? [];
    if (claim && !list.includes(claim)) list.push(claim);
    claims.set(n, list);
  }
  const citations: Citation[] = [];
  for (const n of markerIndices(text)) {
    const item = registry.get(n)!;
    const claimText = (claims.get(n) ?? []).join(' ');
    citations.push({
      index: n,
      target: item.target,
      quote: bestQuote(claimText || item.text.slice(0, 200), item.text),
      verification: 'unchecked',
    });
  }
  return { text, citations, claims };
}

/** Deterministic lexical support check (used by the mock verifier and as a fallback). */
export function lexicalVerdict(claim: string, quote: string, fullText?: string): VerificationState {
  const o = Math.max(overlap(claim, quote), fullText ? overlap(claim, fullText) * 0.9 : 0);
  if (o >= 0.5) return 'verified';
  if (o >= 0.2) return 'partial';
  return 'unsupported';
}

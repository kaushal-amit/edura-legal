import { detectLanguage, legalAbbreviationsFor } from '@edura/shared';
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

  /**
   * Register an existing citation (e.g. from a grid cell) as citable again. Items dedupe by chunk; pass
   * `opts.key` to keep several passages of one chunk apart (e.g. one citable per chronology fact quote).
   */
  addTarget(target: CitationTarget, text: string, opts: { key?: string } = {}): CitableItem {
    const key = opts.key ? `${this.keyOf(target)}#${opts.key}` : this.keyOf(target);
    const existing = this.keys.get(key);
    if (existing) return this.items.get(existing)!;
    const label = target.kind === 'file'
      ? [target.fileName, target.page ? `p. ${target.page}` : null].filter(Boolean).join(', ')
      : target.title;
    const item: CitableItem = { index: this.next++, target, text, label };
    if (opts.key) {
      // Only under its own key, so plain addTarget calls for the same chunk don't resolve to this passage.
      this.items.set(item.index, item);
      this.keys.set(key, item.index);
    } else {
      this.restore(item);
    }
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
const MARKER_LITERAL_RE = /\[\[c:\d+\]\]/;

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
  // Phase 6: the source's own language adds its legal abbreviations ("gem.", "art.") — never a union of all languages.
  const extra = legalAbbreviationsFor(detectLanguage(text));
  const spans: [number, number][] = [];
  const push = (s: number, e: number) => {
    while (s < e && /\s/.test(text[s]!)) s++;
    while (e > s && /\s/.test(text[e - 1]!)) e--;
    if (e - s >= 3) spans.push([s, e]);
  };
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\n') { push(start, i); start = i + 1; continue; }
    if (ch === ';') { push(start, i + 1); start = i + 1; continue; }
    if (ch !== '.' && ch !== '!' && ch !== '?') continue;
    // Take a run of terminators and closing quotes/brackets: `."`, `?!`, `.)`.
    let j = i + 1;
    while (j < text.length && /[.!?"'”’)\]]/.test(text[j]!)) j++;
    // A sentence ends only before whitespace or the end of the text: "4.1", "s.2" and "e.g.," never split.
    if (j < text.length && !/\s/.test(text[j]!)) { i = j - 1; continue; }
    // A full stop inside a closing quote or bracket (`no."`) always ends the sentence.
    if (ch === '.' && !/["'”’)\]]/.test(text.slice(i + 1, j)) && !isSentenceEndingPeriod(text, start, i, j, extra)) { i = j - 1; continue; }
    push(start, j);
    start = j;
    i = j - 1;
  }
  push(start, text.length);
  return spans;
}

/** Abbreviations that end in a full stop without ending a sentence (lower-cased, without the stop). */
const ABBREVIATIONS = new Set(('mr mrs ms dr prof sr jr st inc ltd co corp llc llp plc bv gmbh ag sa nv pty v vs cf ibid id al etc ' +
  'approx dept govt est fig op cit').split(' '));
/** Abbreviations that only count as such before a number ("No. 45", "Art. 46", "para. 3", "Jan. 2024"). */
const NUMBERED_ABBREVIATIONS = new Set(('no nos art arts para paras sec secs s ss cl cls ch chap reg regs dir vol p pp ' +
  'jan feb mar apr jun jul aug sep sept oct nov dec').split(' '));

/** Whether the full stop at `dot` ends a sentence (not an abbreviation, initial or clause number). */
type LegalAbbreviations = ReturnType<typeof legalAbbreviationsFor>;
const NO_EXTRA: LegalAbbreviations = legalAbbreviationsFor(null);

function isSentenceEndingPeriod(
  text: string, lineStart: number, dot: number, after: number, extra: LegalAbbreviations = NO_EXTRA,
): boolean {
  let k = dot;
  while (k > lineStart && /[\p{L}\p{N}.]/u.test(text[k - 1]!)) k--;
  const word = text.slice(k, dot);
  if (!word) return true;
  // Clause numbering at the start of a line: "4." in "4. LIMITATION OF LIABILITY", "(a)." stays with its line.
  if (/^\d+(?:\.\d+)*$/.test(word) && !text.slice(lineStart, k).trim()) return false;
  // Initials and dotted abbreviations: "U.S.A", "N.Y", "e.g", "i.e", "J".
  if (/^(?:\p{L}\.)*\p{L}$/u.test(word) && word.replace(/\./g, '').length <= 3 && (word.includes('.') || /^\p{Lu}$/u.test(word))) return false;
  const lower = word.toLowerCase();
  if (ABBREVIATIONS.has(lower) || extra.abbreviations.has(lower)) return false;
  if ((NUMBERED_ABBREVIATIONS.has(lower) || extra.numbered.has(lower)) && /^\s*\d/.test(text.slice(after, after + 4))) return false;
  return true;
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
  // In a markdown table a marker cites its own cell, not the rest of the row.
  const cell = tableCellClaim(text, markerPos);
  if (cell) return cell;
  let start = markerPos;
  while (start > 0) {
    const ch = text[start - 1]!;
    if (ch === '\n') break;
    // A sentence ends at . ! ? followed by whitespace, also when closing quotes / brackets or the previous
    // sentence's own markers sit between the punctuation and the space: `said "no."  Next` / `ends.[[c:1]] Next`.
    if (/\s/.test(text[start] ?? ' ') && /[.!?"'”’)\]]/.test(ch) && SENTENCE_END_RE.test(text.slice(Math.max(0, start - 120), start))
      && /\S/.test(stripMarkers(text.slice(start, markerPos)))) break;
    start--;
  }
  let end = markerPos;
  // include trailing markers / punctuation (and closing quotes) directly after
  const after = text.slice(markerPos).match(/^(?:\[\[c:\d+\]\]|[ 	,;])*[.!?]?["'”’)]*/);
  end += after ? after[0].length : 0;
  // Several markers in one sentence ("confirmed for: A (California) [[c:1]], B (Delaware) [[c:2]]"): each
  // marker claims only the stretch since the previous marker, plus the sentence's lead-in up to a colon.
  let segStart = start;
  for (const m of text.slice(start, markerPos).matchAll(MARKER_RE)) {
    const mEnd = start + m.index! + m[0].length;
    if (/\S/.test(stripMarkers(text.slice(mEnd, markerPos)))) segStart = mEnd;
  }
  if (segStart > start) {
    const segment = stripMarkers(text.slice(segStart, end)).replace(/^[\s,;]+(?:(?:and|or)\s+)?/i, '').replace(/\*\*|__/g, '').trim();
    const firstMarker = text.slice(start, markerPos).search(MARKER_LITERAL_RE);
    const lead = text.slice(start, start + firstMarker);
    const colon = lead.lastIndexOf(':');
    const leadIn = colon > 0 ? stripMarkers(lead.slice(0, colon)).replace(/^[\s>*\-#\d.)]+/, '').replace(/\*\*|__/g, '').trim() : '';
    if (leadIn) return `${leadIn}: ${segment}`;
    if (terms(segment).filter((t) => /^\p{L}{3,}$/u.test(t)).length >= 3) return segment;
  }
  const claim = stripMarkers(text.slice(start, end)).replace(/^[\s>*\-#\d.)]+/, '').replace(/\*\*|__/g, '').trim();
  // A marker on a heading ("## Points to check [[c:2]]", "**Termination** [[c:2]]", "Key risks: [[c:2]]")
  // cites what the section underneath says, so the claim is the heading plus its first block.
  const heading = headingAt(text, markerPos);
  if (heading !== null) {
    const body = sectionBody(text, markerPos);
    if (body) return `${heading} ${body}`.trim();
  }
  // A terse claim ("MSA-1001", "MSA-1000, 1003, 1006", "The term is 60 months") means little alone.
  // Its context is, in order: the previous sentence on the same line ("Every cap is a fixed amount.
  // Examples are MSA-1003 [[c:9]]"), the parent bullet of a nested item, or the lead-in line / heading
  // above the list ("Terminate within 60 days of a Change of Control:").
  if (isTerse(claim)) {
    const context = previousSentence(text, start) ?? parentItem(text, start) ?? listLeadIn(text, start);
    if (context) return `${context} ${claim}`.trim();
  }
  return claim;
}

/** Almost no real words: identifiers, numbers and one or two words. */
const isTerse = (claim: string) => terms(claim).filter((t) => /^\p{L}{3,}$/u.test(t) && t !== 'msa').length < 3;

const plainLine = (s: string) => stripMarkers(s).replace(/^[\s>*+\-#\d.)]+/, '').replace(/\*\*|__/g, '').trim();

/** The last non-terse sentence before `start` on the same line, if any. */
function previousSentence(text: string, start: number): string | null {
  const lineBegin = text.lastIndexOf('\n', start - 1) + 1;
  const before = plainLine(text.slice(lineBegin, start));
  if (!before) return null;
  const spans = sentenceSpans(before);
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = before.slice(spans[i]![0], spans[i]![1]).trim();
    if (!isTerse(s)) return s;
  }
  return null;
}

/** For an indented list item, the nearest less-indented list item above it (its parent). */
function parentItem(text: string, start: number): string | null {
  const lineBegin = text.lastIndexOf('\n', start - 1) + 1;
  const nl = text.indexOf('\n', lineBegin);
  const line = text.slice(lineBegin, nl < 0 ? text.length : nl);
  const item = /^(\s*)(?:[-*+]|\d+[.)])\s/.exec(line);
  if (!item || item[1]!.length === 0) return null;
  const indent = item[1]!.length;
  const before = text.slice(0, lineBegin).split('\n');
  for (let i = before.length - 1; i >= 0; i--) {
    const m = /^(\s*)(?:[-*+]|\d+[.)])\s/.exec(before[i]!);
    if (!before[i]!.trim() || (m && m[1]!.length >= indent)) continue;
    if (!m) return null; // left the list
    return plainLine(before[i]!).replace(/[:\s]+$/, '') || null;
  }
  return null;
}

/** Cells of a markdown table row with their [start, end) offsets in `text` (outer pipes excluded). */
function tableCells(text: string, lineBegin: number, line: string): { s: number; e: number; v: string }[] {
  const cells: { s: number; e: number; v: string }[] = [];
  let s = line.indexOf('|') + 1;
  for (let i = s; i <= line.length; i++) {
    if (i === line.length || line[i] === '|') {
      if (i < line.length || line.slice(s).trim()) cells.push({ s: lineBegin + s, e: lineBegin + i, v: line.slice(s, i) });
      s = i + 1;
    }
  }
  return cells;
}

const cellText = (v: string) => stripMarkers(v).replace(/\*\*|__/g, '').trim();

/** Header names of columns that only order rows (never a row label). */
const RANK_HEADER_RE = /^(?:#|no\.?|rank(?:ing)?|order|position)$/i;

/**
 * The claim for a marker inside a markdown table cell, or null when the marker is not in a table body:
 * - "<row label> — <column header>: <cell>" when the cell says something itself. The row label is the
 *   first cell to its left with words in it, skipping rank columns.
 * - "<lead-in above the table> — <header>: <cell>; …" for every other cell when the marked cell holds
 *   only the marker (a "Source" column): then the source backs the whole row.
 */
function tableCellClaim(text: string, markerPos: number): string | null {
  const lineBegin = text.lastIndexOf('\n', markerPos - 1) + 1;
  const nl = text.indexOf('\n', markerPos);
  const line = text.slice(lineBegin, nl < 0 ? text.length : nl);
  if (!/^\s*\|/.test(line)) return null;
  const cells = tableCells(text, lineBegin, line);
  const col = cells.findIndex((c) => markerPos >= c.s && markerPos < c.e);
  if (col < 0) return null;
  // The header is the first line of this block of table lines.
  const lines = text.slice(0, lineBegin).split('\n');
  lines.pop(); // the empty remainder after the last newline
  let header: string | null = null;
  let headerAt = -1;
  for (let i = lines.length - 1; i >= 0 && /^\s*\|/.test(lines[i]!); i--) { header = lines[i]!; headerAt = i; }
  if (!header) return null;
  const names = tableCells(text, 0, header).map((c) => cellText(c.v));
  const values = cells.map((c) => cellText(c.v));
  const own = values[col]!;
  if (!/\p{L}{2,}|\d/u.test(own)) {
    const pairs = values.map((v, i) => (i === col || !v ? '' : names[i] ? `${names[i]}: ${v}` : v)).filter(Boolean);
    if (!pairs.length) return null;
    const headerBegin = lines.slice(0, headerAt).reduce((n, l) => n + l.length + 1, 0);
    const lead = listLeadIn(text, headerBegin);
    return `${lead ? `${lead} — ` : ''}${pairs.join('; ')}`;
  }
  const label = values.slice(0, col).find((v, i) => /\p{L}/u.test(v) && !RANK_HEADER_RE.test(names[i] ?? '')) ?? '';
  const name = names[col] ?? '';
  return `${label ? `${label} — ` : ''}${name ? `${name}: ` : ''}${own}`;
}

const SENTENCE_END_RE =/[.!?]["'”’)]*(?:\s*\[\[c:\d+\]\])*$/;

/** If the marker sits on a heading line, the heading text (markers and markup removed); otherwise null. */
function headingAt(text: string, markerPos: number): string | null {
  const lineBegin = text.lastIndexOf('\n', markerPos - 1) + 1;
  const nl = text.indexOf('\n', markerPos);
  const line = text.slice(lineBegin, nl < 0 ? text.length : nl);
  const plain = stripMarkers(line).trim();
  const isHeading = /^#{1,6}\s/.test(plain)
    || /^(\*\*|__)[^*_]+\1:?$/.test(plain)
    || (plain.endsWith(':') && plain.length <= 100 && !STRUCTURED_LINE_RE.test(line));
  if (!isHeading) return null;
  return plain.replace(/^#+\s*/, '').replace(/\*\*|__/g, '').replace(/:$/, '').trim();
}

/** The first block (paragraph or list) under the line containing `markerPos`, markers and bullets removed. */
function sectionBody(text: string, markerPos: number, maxLen = 400): string {
  const nl = text.indexOf('\n', markerPos);
  if (nl < 0) return '';
  const out: string[] = [];
  for (const line of text.slice(nl + 1).split('\n')) {
    if (!line.trim()) { if (out.length) break; continue; }
    if (/^\s*#{1,6}\s/.test(line)) break;
    if (/^\s*\|?[\s:|-]+\|?\s*$/.test(line)) continue; // table separator
    out.push(stripMarkers(line).replace(/^[\s>*+\-\d.)|]+/, '').replace(/\*\*|__/g, '').trim());
    if (out.join(' ').length >= maxLen) break;
  }
  return out.join(' ').slice(0, maxLen).trim();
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

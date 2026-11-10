import type { ChunkDraft, ParsedPage } from './types.js';

/** Rough token estimate (~4 chars per token for English legal prose). */
export function estimateTokens(s: string): number {
  return Math.max(1, Math.ceil(s.length / 4));
}

export interface Heading { level: number; label: string }

const MAX_LABEL = 80;

function shortLabel(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim().replace(/[.:;,\-–—\s]+$/, '');
  return t.length > MAX_LABEL ? t.slice(0, MAX_LABEL - 1).trimEnd() + '…' : t;
}

/** Title part of a clause body: "Change of Control. Upon any..." -> "Change of Control". */
function clauseTitle(rest: string): string {
  const r = rest.trim();
  if (!r) return '';
  const stop = r.search(/[.;:](\s|$)/);
  if (stop > 0 && stop <= 70) return r.slice(0, stop);
  return r.length <= 70 ? r : r.slice(0, 60).replace(/\s+\S*$/, '') + '…';
}

/**
 * Detects a heading / numbered clause at the start of a line. Levels: 1 = Article/Part/Schedule,
 * 2 = top-level numbered section or ALL-CAPS heading, 3+ = sub-clauses ("12.3" = 3).
 */
export function detectHeading(line: string): Heading | null {
  const t = line.trim();
  if (!t || t.length > 300) return null;
  let m: RegExpExecArray | null;

  if ((m = /^(#{1,6})\s+(.+)$/.exec(t))) return { level: m[1].length, label: shortLabel(m[2]) };

  if ((m = /^(ARTICLE|Article|PART|Part|CHAPTER|Chapter|TITLE|Title)\s+([IVXLCDM]+|\d+|[A-Z])\b[.:\s\-–—]*(.*)$/.exec(t))) {
    const title = clauseTitle(m[3]);
    return { level: 1, label: shortLabel(`${m[1]} ${m[2]}${title ? ' ' + title : ''}`) };
  }
  if ((m = /^(SCHEDULE|Schedule|EXHIBIT|Exhibit|ANNEX|Annex|APPENDIX|Appendix)\s+([A-Z0-9IVX]{1,6})\b[.:\s\-–—]*(.*)$/.exec(t))) {
    const title = clauseTitle(m[3]);
    return { level: 1, label: shortLabel(`${m[1]} ${m[2]}${title ? ' ' + title : ''}`) };
  }
  if ((m = /^(SECTION|Section|Sec\.|§)\s*(\d{1,3}(?:\.\d{1,3})*[A-Za-z]?)\b[.:\s\-–—]*(.*)$/.exec(t))) {
    const depth = m[2].split('.').length;
    const title = clauseTitle(m[3]);
    const word = m[1] === '§' ? '§' : m[1].replace(/^SECTION$/, 'Section');
    return { level: 1 + depth, label: shortLabel(`${word}${word === '§' ? '' : ' '}${m[2]}${title ? ' ' + title : ''}`) };
  }
  // Numbered clauses: "1. Definitions", "12.3 Change of Control. Upon...", "4.2.1) The Supplier..."
  if ((m = /^(\d{1,3}(?:\.\d{1,3})*)(?:\.|\))?\s+([A-Z(“"'‘].*)$/.exec(t))) {
    const num = m[1];
    // Reject things that look like years / amounts ("2024 Revenue", "100 Shares") for single numbers > 3 digits (regex caps at 3) or big values.
    if (!num.includes('.') && Number(num) > 200) return null;
    const depth = num.split('.').length;
    const title = clauseTitle(m[2]);
    return { level: 1 + depth, label: shortLabel(`${num}${title ? ' ' + title : ''}`) };
  }
  // ALL-CAPS short line ("CONFIDENTIALITY", "TERMS AND CONDITIONS")
  if (t.length <= 80 && /^[A-Z][A-Z0-9 ,;:'’&()\-–\/]+$/.test(t) && (t.match(/[A-Z]/g)?.length ?? 0) >= 4) {
    return { level: 2, label: shortLabel(t) };
  }
  return null;
}

interface Unit {
  start: number; end: number; section: string | null;
  /** starts with a heading / numbered clause */
  heading: boolean;
  /** a short heading-only line (no body text) */
  title: boolean;
}

/** Splits [start,end) into pieces of at most maxChars, preferring sentence then word boundaries. */
function splitRange(text: string, start: number, end: number, maxChars: number): [number, number][] {
  const out: [number, number][] = [];
  let s = start;
  while (end - s > maxChars) {
    const hardEnd = s + maxChars;
    const minCut = s + Math.floor(maxChars * 0.5);
    let cut = -1;
    for (let i = hardEnd; i > minCut; i--) {
      const ch = text[i - 1];
      if ((ch === '.' || ch === ';' || ch === '!' || ch === '?' || ch === '\n') && /\s/.test(text[i] ?? ' ')) { cut = i; break; }
    }
    if (cut < 0) {
      for (let i = hardEnd; i > minCut; i--) if (/\s/.test(text[i] ?? '')) { cut = i; break; }
    }
    if (cut < 0) cut = hardEnd;
    out.push([s, cut]);
    s = cut;
  }
  if (end > s) out.push([s, end]);
  return out;
}

function pageAt(pages: ParsedPage[], pos: number): number | null {
  if (!pages.length) return null;
  let best: ParsedPage | null = null;
  for (const p of pages) {
    if (pos >= p.charStart && pos < p.charEnd) return p.page;
    if (p.charStart <= pos) best = p;
  }
  return (best ?? pages[0]).page;
}

/** Splits text into paragraph/heading units with their heading-path section. */
function buildUnits(text: string, maxChars: number): Unit[] {
  const units: Unit[] = [];
  const stack: Heading[] = [];
  const sectionOf = () => (stack.length ? stack.slice(-3).map((h) => h.label).join(' > ') : null);

  let blockStart = -1;
  let blockEnd = -1;
  let blockHeading = false;
  let blockLabelLen = 0;
  const flush = () => {
    if (blockStart < 0) return;
    const section = sectionOf();
    for (const [s, e] of splitRange(text, blockStart, blockEnd, maxChars)) {
      const heading = blockHeading && s === blockStart;
      // a "title" is a heading line with no body text beyond its label (e.g. "ARTICLE XII TERMINATION")
      const body = text.slice(s, e).trim();
      const title = heading && !body.includes('\n') && body.length <= blockLabelLen + 12;
      units.push({ start: s, end: e, heading, title, section });
    }
    blockStart = -1;
    blockHeading = false;
  };

  let pos = 0;
  while (pos <= text.length) {
    let nl = text.indexOf('\n', pos);
    if (nl < 0) nl = text.length;
    const line = text.slice(pos, nl);
    if (!line.trim()) {
      flush();
    } else {
      const h = detectHeading(line);
      if (h) {
        flush();
        while (stack.length && stack[stack.length - 1].level >= h.level) stack.pop();
        stack.push(h);
        blockHeading = true;
        blockLabelLen = h.label.length;
      }
      if (blockStart < 0) blockStart = pos;
      blockEnd = nl;
    }
    pos = nl + 1;
  }
  flush();
  return units;
}

/**
 * Section-aware chunker. Paragraph units are packed greedily up to ~targetTokens; a heading or
 * numbered clause starts a new chunk once the current one is reasonably full. Consecutive chunks
 * inside a section overlap by ~overlapTokens. Every chunk's text equals text.slice(charStart, charEnd).
 */
export function chunkText(
  text: string,
  pages: ParsedPage[],
  opts: { targetTokens?: number; overlapTokens?: number } = {},
): ChunkDraft[] {
  const target = Math.max(50, opts.targetTokens ?? 500);
  const overlap = Math.max(0, Math.min(opts.overlapTokens ?? 60, Math.floor(target / 2)));
  const maxChars = target * 4;
  const overlapChars = overlap * 4;
  const minChars = Math.floor(maxChars * 0.3);

  const units = buildUnits(text, maxChars);
  const drafts: ChunkDraft[] = [];

  const emit = (start: number, end: number, section: string | null) => {
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    if (end <= start) return;
    const t = text.slice(start, end);
    drafts.push({
      ordinal: drafts.length, text: t, section, page: pageAt(pages, start),
      charStart: start, charEnd: end, tokenCount: estimateTokens(t),
    });
  };

  interface Cur {
    start: number; end: number; section: string | null;
    /** true while the chunk holds only short title lines (e.g. "ARTICLE XII TERMINATION") */
    onlyTitles: boolean;
    /** start + section of the run of title lines at the end of the chunk, if any */
    tail: { start: number; section: string | null } | null;
  }
  const open = (start: number, u: Unit): Cur => ({
    start, end: u.end, section: u.section, onlyTitles: u.title && start === u.start,
    tail: u.title ? { start: u.start, section: u.section } : null,
  });

  let cur: Cur | null = null;
  for (const u of units) {
    if (!cur) { cur = open(u.start, u); continue; }
    const curLen = cur.end - cur.start;
    const wouldBe = u.end - cur.start;
    const sectionBreak = u.heading && curLen >= minChars;
    // Never emit a chunk that is only short titles: keep them with the body that follows.
    const tooBig = wouldBe > maxChars && !(cur.onlyTitles && curLen < minChars);
    if (tooBig || sectionBreak) {
      if (cur.tail && cur.tail.start > cur.start) {
        // Move trailing title lines into the next chunk so a heading is never orphaned at a chunk end.
        emit(cur.start, cur.tail.start, cur.section);
        const tail: NonNullable<Cur["tail"]> = cur.tail;
        cur = { start: tail.start, end: u.end, section: u.heading ? u.section : tail.section, onlyTitles: u.title, tail: u.title ? tail : null };
        continue;
      }
      emit(cur.start, cur.end, cur.section);
      let nextStart = u.start;
      if (!u.heading && overlapChars > 0) {
        let p = Math.max(cur.start + Math.ceil(curLen / 2), cur.end - overlapChars);
        // snap forward to a word boundary
        while (p < cur.end && p > cur.start && !/\s/.test(text[p - 1])) p++;
        if (p < cur.end) nextStart = p;
      }
      cur = open(nextStart, u);
    } else {
      cur.end = u.end;
      // A chunk that so far holds only titles takes the deeper heading path ("Article XII > 12.3 ...").
      if (cur.section == null || (cur.onlyTitles && u.heading)) cur.section = u.section;
      if (!u.title) cur.onlyTitles = false;
      cur.tail = u.title ? (cur.tail ?? { start: u.start, section: u.section }) : null;
    }
  }
  if (cur) emit(cur.start, cur.end, cur.section);
  return drafts;
}

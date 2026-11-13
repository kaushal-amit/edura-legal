import JSZip from 'jszip';
import { findExact } from './heuristics.js';
import type { RedlineChange, RedlineResult, RedlineUnplaced } from './redline.js';

/**
 * Applies accepted contract changes as real Word tracked changes INSIDE the original .docx, so the
 * export keeps the document's styles, numbering, headers/footers, fonts and run formatting.
 *
 * Only the main document part (word/document.xml) and word/settings.xml (to switch on
 * `w:trackRevisions`) are rewritten; every other part of the package is copied unchanged. The XML is
 * handled with a small lossless tree (raw attribute / text strings are kept verbatim), so markup that
 * is not touched by a change round-trips byte-for-byte.
 */

const W_NS = ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main'];
const OFFICE_DOC_REL = /\/officeDocument$/;
const SETTINGS_REL = /\/settings$/;

// ───────────────────────── Minimal lossless XML tree ─────────────────────────

interface XEl { type: 'el'; name: string; attrs: string; tail: string; selfClosing: boolean; children: XNode[]; parent: XEl | null }
interface XText { type: 'text'; raw: string; parent: XEl | null }
interface XOther { type: 'other'; raw: string; parent: XEl | null }
type XNode = XEl | XText | XOther;

const TAG_RE = /<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)(\s*)(\/?)>/y;

function parseXml(src: string): XEl {
  const root: XEl = { type: 'el', name: '#document', attrs: '', tail: '', selfClosing: false, children: [], parent: null };
  let cur = root;
  let i = 0;
  const pushRaw = (type: 'text' | 'other', raw: string) => { if (raw) cur.children.push({ type, raw, parent: cur }); };
  const until = (from: number, end: string) => {
    const j = src.indexOf(end, from);
    if (j < 0) throw new Error('Malformed XML: unterminated markup');
    return j + end.length;
  };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { pushRaw('text', src.slice(i)); break; }
    if (lt > i) pushRaw('text', src.slice(i, lt));
    let j: number;
    if (src.startsWith('<!--', lt)) j = until(lt + 4, '-->');
    else if (src.startsWith('<![CDATA[', lt)) j = until(lt + 9, ']]>');
    else if (src.startsWith('<?', lt)) j = until(lt + 2, '?>');
    else if (src.startsWith('<!', lt)) {
      if (src.slice(lt, lt + 200).includes('[')) throw new Error('Unsupported XML: DTD internal subset');
      j = until(lt + 2, '>');
    } else if (src.startsWith('</', lt)) {
      j = until(lt + 2, '>');
      const name = src.slice(lt + 2, j - 1).trim();
      if (name !== cur.name || !cur.parent) throw new Error(`Malformed XML: unexpected </${name}>`);
      cur = cur.parent;
      i = j;
      continue;
    } else {
      TAG_RE.lastIndex = lt;
      const m = TAG_RE.exec(src);
      if (!m) throw new Error('Malformed XML: bad start tag');
      const e: XEl = { type: 'el', name: m[1]!, attrs: m[2]!, tail: m[3]!, selfClosing: m[4] === '/', children: [], parent: cur };
      cur.children.push(e);
      if (!e.selfClosing) cur = e;
      i = TAG_RE.lastIndex;
      continue;
    }
    pushRaw('other', src.slice(lt, j));
    i = j;
  }
  if (cur !== root) throw new Error(`Malformed XML: <${cur.name}> is not closed`);
  return root;
}

function serialize(n: XNode): string {
  if (n.type !== 'el') return n.raw;
  const inner = n.children.map(serialize).join('');
  if (n.name === '#document') return inner;
  if (n.selfClosing && !n.children.length) return `<${n.name}${n.attrs}${n.tail}/>`;
  return `<${n.name}${n.attrs}${n.tail}>${inner}</${n.name}>`;
}

const decode = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e: string) => {
  switch (e) {
    case 'lt': return '<';
    case 'gt': return '>';
    case 'amp': return '&';
    case 'quot': return '"';
    case 'apos': return "'";
    default: return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  }
});
// eslint-disable-next-line no-control-regex
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
const escText = (s: string) => clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;');

function getAttr(e: XEl, name: string): string | null {
  const re = /\s+([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let m = re.exec(e.attrs); m; m = re.exec(e.attrs)) if (m[1] === name) return decode(m[2] ?? m[3] ?? '');
  return null;
}

function setAttr(e: XEl, name: string, value: string | null): void {
  const re = /\s+([^\s=]+)\s*=\s*(?:"[^"]*"|'[^']*')/g;
  let found = false;
  let out = e.attrs.replace(re, (whole, n: string) => {
    if (n !== name) return whole;
    found = true;
    return value === null ? '' : ` ${name}="${escAttr(value)}"`;
  });
  if (!found && value !== null) out += ` ${name}="${escAttr(value)}"`;
  e.attrs = out;
}

function textContent(e: XEl): string {
  let s = '';
  for (const c of e.children) {
    if (c.type === 'text') s += decode(c.raw);
    else if (c.type === 'other' && c.raw.startsWith('<![CDATA[')) s += c.raw.slice(9, -3);
    else if (c.type === 'el') s += textContent(c);
  }
  return s;
}

const elements = (e: XEl): XEl[] => e.children.filter((c): c is XEl => c.type === 'el');

function clone<T extends XNode>(n: T, parent: XEl | null = null): T {
  if (n.type !== 'el') return { ...n, parent };
  const e: XEl = { ...n, children: [], parent };
  e.children = n.children.map((c) => clone(c, e));
  return e as T;
}

function insertAt(parent: XEl, index: number, ...nodes: XNode[]): void {
  for (const n of nodes) n.parent = parent;
  parent.children.splice(index, 0, ...nodes);
}
function insertBefore(ref: XNode, ...nodes: XNode[]): void { insertAt(ref.parent!, ref.parent!.children.indexOf(ref), ...nodes); }
function insertAfter(ref: XNode, ...nodes: XNode[]): void { insertAt(ref.parent!, ref.parent!.children.indexOf(ref) + 1, ...nodes); }
function detach(n: XNode): void {
  const p = n.parent;
  if (p) p.children.splice(p.children.indexOf(n), 1);
  n.parent = null;
}

function findDeep(e: XEl, pred: (x: XEl) => boolean): XEl | null {
  for (const c of elements(e)) {
    if (pred(c)) return c;
    const hit = findDeep(c, pred);
    if (hit) return hit;
  }
  return null;
}

/** Prefix bound to the WordprocessingML namespace on the root element ('' for a default namespace). */
function wordPrefix(root: XEl): string {
  const top = elements(root)[0];
  if (!top) throw new Error('Empty XML part');
  const re = /\s+xmlns(?::([^\s=]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let m = re.exec(top.attrs); m; m = re.exec(top.attrs)) {
    if (W_NS.includes(m[2] ?? m[3] ?? '')) return m[1] ?? '';
  }
  throw new Error('Not a WordprocessingML part');
}

// ───────────────────────── WordprocessingML helpers ─────────────────────────

class W {
  constructor(readonly prefix: string) {}
  n(local: string): string { return this.prefix ? `${this.prefix}:${local}` : local; }
  is(e: XNode | null | undefined, ...locals: string[]): boolean {
    return !!e && e.type === 'el' && locals.some((l) => e.name === this.n(l));
  }
  local(e: XEl): string | null {
    if (!this.prefix) return e.name.includes(':') ? null : e.name;
    return e.name.startsWith(`${this.prefix}:`) ? e.name.slice(this.prefix.length + 1) : null;
  }
  el(local: string, attrs: Record<string, string> = {}, children: XNode[] = [], selfClosing = false): XEl {
    const a = Object.entries(attrs).map(([k, v]) => ` ${k.includes(':') ? k : this.n(k)}="${escAttr(v)}"`).join('');
    const e: XEl = { type: 'el', name: this.n(local), attrs: a, tail: '', selfClosing, children: [], parent: null };
    for (const c of children) { c.parent = e; e.children.push(c); }
    return e;
  }
  child(e: XEl, local: string): XEl | null { return elements(e).find((c) => this.is(c, local)) ?? null; }
}

/** Visible text length of a run child: w:t text, tab, break, non-breaking hyphen; everything else is zero width. */
function atomText(w: W, c: XEl): string {
  switch (w.local(c)) {
    case 't': return textContent(c);
    case 'tab': return '\t';
    case 'br': case 'cr': return '\n';
    case 'noBreakHyphen': return '-';
    default: return '';
  }
}

interface RunInfo { run: XEl; start: number; end: number }
interface ParaInfo { p: XEl; start: number; end: number; runs: RunInfo[] }

/** Containers inside a paragraph whose runs are visible text. Deleted / moved-away text and text boxes are skipped. */
const INLINE_CONTAINERS = ['ins', 'moveTo', 'hyperlink', 'smartTag', 'sdt', 'sdtContent', 'fldSimple', 'customXml', 'bdo', 'dir'];

function collectParagraphs(w: W, body: XEl): XEl[] {
  const out: XEl[] = [];
  const visit = (e: XEl) => {
    for (const c of elements(e)) {
      if (w.is(c, 'p')) out.push(c);
      else if (w.is(c, 'txbxContent', 'sectPr') || /(^|:)Fallback$/.test(c.name)) continue;
      else visit(c);
    }
  };
  visit(body);
  return out;
}

function buildModel(w: W, paragraphs: XEl[]): { text: string; paras: ParaInfo[] } {
  let text = '';
  const paras: ParaInfo[] = [];
  for (const p of paragraphs) {
    if (paras.length) text += '\n';
    const start = text.length;
    const runs: RunInfo[] = [];
    const walk = (e: XEl) => {
      for (const c of elements(e)) {
        if (w.is(c, 'r')) {
          const rs = text.length;
          for (const a of elements(c)) text += atomText(w, a);
          if (text.length > rs) runs.push({ run: c, start: rs, end: text.length });
        } else if (w.is(c, ...INLINE_CONTAINERS)) walk(c);
      }
    };
    walk(p);
    paras.push({ p, start, end: text.length, runs });
  }
  return { text, paras };
}

/** Splits `run` so that its first `k` visible characters end up in a new run inserted before it (same w:rPr). */
function splitRun(w: W, run: XEl, k: number): void {
  const left: XEl = { ...run, children: [], parent: null, selfClosing: false };
  const keep: XNode[] = [];
  let pos = 0;
  for (const c of run.children) {
    if (c.type === 'el' && w.is(c, 'rPr')) {
      keep.push(c);
      const copy = clone(c, left);
      left.children.push(copy);
      continue;
    }
    if (pos >= k) { keep.push(c); continue; }
    const len = c.type === 'el' ? atomText(w, c).length : 0;
    if (pos + len <= k) {
      c.parent = left;
      left.children.push(c);
    } else {
      // Only a w:t carries more than one character: split its text.
      const s = textContent(c as XEl);
      const a = clone(c as XEl, left);
      a.children = [{ type: 'text', raw: escText(s.slice(0, k - pos)), parent: a }];
      a.selfClosing = false;
      setAttr(a, 'xml:space', 'preserve');
      left.children.push(a);
      const b = c as XEl;
      b.children = [{ type: 'text', raw: escText(s.slice(k - pos)), parent: b }];
      setAttr(b, 'xml:space', 'preserve');
      keep.push(b);
    }
    pos += len;
  }
  run.children = keep;
  insertBefore(run, left);
}

// ───────────────────────── Public API ─────────────────────────

interface Span { start: number; end: number; first: number; last: number; replacement: string }

export async function applyRedlineToDocx(a: {
  original: Buffer | Uint8Array; changes: RedlineChange[]; author?: string; date?: Date;
}): Promise<RedlineResult> {
  const author = a.author ?? 'Edura';
  const date = (a.date ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const zip = await JSZip.loadAsync(a.original);

  const rootRels = await zip.file('_rels/.rels')?.async('string');
  const docPath = (rootRels && relTarget(rootRels, OFFICE_DOC_REL, '')) || 'word/document.xml';
  const docFile = zip.file(docPath);
  if (!docFile) throw new Error('Not a .docx: main document part not found');
  const docXml = await docFile.async('string');
  const root = parseXml(docXml);
  const w = new W(wordPrefix(root));
  const body = findDeep(root, (e) => w.is(e, 'body'));
  if (!body) throw new Error('Not a .docx: w:body not found');

  // Revision ids must not collide with any existing w:id (ins/del/comments/…) anywhere in the package.
  let nextId = 1;
  for (const f of Object.values(zip.files)) {
    if (f.dir || !/\.xml$/i.test(f.name) || !f.name.startsWith(docPath.replace(/[^/]+$/, ''))) continue;
    const s = f.name === docPath ? docXml : await f.async('string');
    for (const m of s.matchAll(/\s(?:[A-Za-z_][\w.-]*:)?id\s*=\s*["'](\d{1,10})["']/g)) nextId = Math.max(nextId, Number(m[1]) + 1);
  }
  const rev = () => ({ id: String(nextId++), author, date });

  const paragraphs = collectParagraphs(w, body);
  let model = buildModel(w, paragraphs);
  const paraAt = (pos: number) => model.paras.findIndex((p) => pos >= p.start && pos <= p.end);

  // 1. Locate every change in the visible paragraph text.
  const spans: Span[] = [];
  const unmatched: string[] = [];
  const unplaced: RedlineUnplaced[] = [];
  const additions: string[] = [];
  for (const c of a.changes) {
    const replacement = c.replacement.replace(/\r\n?/g, '\n').trim();
    if (!c.original || !c.original.trim()) {
      if (replacement) additions.push(replacement);
      continue;
    }
    const hit = findExact(model.text, c.original.replace(/\r\n?/g, '\n'));
    const first = hit ? paraAt(hit.start) : -1;
    const last = hit ? paraAt(hit.end) : -1;
    const overlaps = !!hit && spans.some((s) => hit.start < s.end && s.start < hit.end);
    // A clause may span paragraphs of one container (body, one table cell…), never cross cells or tables.
    const sameContainer = first >= 0 && last >= first
      && model.paras.slice(first, last + 1).every((p) => p.p.parent === model.paras[first]!.p.parent);
    if (!hit || overlaps || !sameContainer) {
      const label = c.label ?? c.original.slice(0, 60);
      unmatched.push(label);
      unplaced.push({ ...(c.id ? { id: c.id } : {}), label, reason: !hit ? 'not_found' : overlaps ? 'overlap' : 'crosses_structure' });
      continue;
    }
    spans.push({ start: hit.start, end: hit.end, first, last, replacement });
  }

  // 2. Split runs at every match boundary so each run is either fully inside or fully outside a change.
  for (const cut of spans.flatMap((s) => [s.start, s.end])) {
    const pi = paraAt(cut);
    const r = model.paras[pi]?.runs.find((x) => x.start < cut && cut < x.end);
    if (!r) continue;
    splitRun(w, r.run, cut - r.start);
    model = buildModel(w, paragraphs);
  }

  // 3. Wrap matched runs in w:del, then add the w:ins replacement after the deletion (last change first).
  spans.sort((x, y) => y.start - x.start);
  const targets = spans.map((s) => model.paras.slice(s.first, s.last + 1)
    .flatMap((p) => p.runs.filter((r) => r.start >= s.start && r.end <= s.end).map((r) => r.run)));
  spans.forEach((s, i) => {
    const runs = targets[i]!;
    const rPr = runs[0] ? w.child(runs[0], 'rPr') : null;
    let lastDel: XEl | null = null;
    for (const run of runs) {
      toDeleted(w, run);
      const prev = run.parent!.children[run.parent!.children.indexOf(run) - 1];
      if (lastDel && prev === lastDel) {
        detach(run);
        run.parent = lastDel;
        lastDel.children.push(run);
      } else {
        const del = w.el('del', rev());
        insertBefore(run, del);
        detach(run);
        run.parent = del;
        del.children.push(run);
        lastDel = del;
      }
    }
    // Paragraph marks inside the deleted span are deleted too, so accepting merges the paragraphs.
    for (const p of model.paras.slice(s.first, s.last)) markParagraph(w, p.p, 'del', rev());
    if (lastDel && s.replacement) insertReplacement(w, lastDel, s.replacement, rPr, rev);
  });

  // 4. New clauses (original: null) go at the end of the body, before the final w:sectPr.
  const sectPr = elements(body).at(-1);
  for (const add of additions) {
    for (const line of toLines(add)) {
      const p = w.el('p');
      markParagraph(w, p, 'ins', rev());
      p.children.push(...insRuns(w, line, null, rev()).map((n) => ((n.parent = p), n)));
      if (sectPr && w.is(sectPr, 'sectPr')) insertBefore(sectPr, p);
      else { p.parent = body; body.children.push(p); }
    }
  }

  zip.file(docPath, serialize(root));
  await enableTrackRevisions(zip, docPath);
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  return { buffer, applied: spans.length + additions.length, unmatched, unplaced };
}

function toLines(s: string): string[] {
  return s.split(/\s*\n\s*/).map((l) => l.trim()).filter(Boolean);
}

/** w:t → w:delText and w:instrText → w:delInstrText within a run that is being deleted. */
function toDeleted(w: W, run: XEl): void {
  for (const c of elements(run)) {
    if (w.is(c, 't')) c.name = w.n('delText');
    else if (w.is(c, 'instrText')) c.name = w.n('delInstrText');
  }
}

/** Marks the paragraph mark of `p` as inserted or deleted (w:pPr/w:rPr/w:ins|w:del). */
function markParagraph(w: W, p: XEl, kind: 'ins' | 'del', r: Record<string, string>): void {
  let pPr = w.child(p, 'pPr');
  if (!pPr) { pPr = w.el('pPr'); insertAt(p, 0, pPr); }
  pPr.selfClosing = false;
  let rPr = w.child(pPr, 'rPr');
  if (!rPr) {
    rPr = w.el('rPr');
    const before = elements(pPr).find((c) => w.is(c, 'sectPr', 'pPrChange'));
    if (before) insertBefore(before, rPr); else insertAt(pPr, pPr.children.length, rPr);
  }
  rPr.selfClosing = false;
  if (w.child(rPr, kind)) return;
  const mark = w.el(kind, r, [], true);
  const ins = w.child(rPr, 'ins');
  if (kind === 'del' && ins) insertAfter(ins, mark); else insertAt(rPr, 0, mark);
}

function insRuns(w: W, line: string, rPr: XEl | null, r: Record<string, string>, breaks: string[] = []): XEl[] {
  const run = w.el('r');
  if (rPr) {
    const copy = clone(rPr, run);
    const strip = (e: XEl) => { e.children = e.children.filter((c) => !(c.type === 'el' && w.is(c, 'rPrChange', 'ins', 'del'))); };
    strip(copy);
    run.children.push(copy);
  }
  const lines = [line, ...breaks];
  lines.forEach((l, li) => {
    if (li > 0) { const br = w.el('br', {}, [], true); br.parent = run; run.children.push(br); }
    l.split('\t').forEach((piece, i) => {
      if (i > 0) { const tab = w.el('tab', {}, [], true); tab.parent = run; run.children.push(tab); }
      if (!piece) return;
      const t = w.el('t', { 'xml:space': 'preserve' }, [{ type: 'text', raw: escText(piece), parent: null }]);
      t.parent = run;
      run.children.push(t);
    });
  });
  return [w.el('ins', r, [run])];
}

/**
 * Places the replacement right after `del`. Multi-paragraph replacements become real paragraphs when the
 * deletion sits directly in a paragraph (the split paragraphs carry inserted paragraph marks, so rejecting
 * merges them back); inside hyperlinks / content controls they fall back to line breaks.
 */
function insertReplacement(w: W, del: XEl, replacement: string, rPr: XEl | null, rev: () => Record<string, string>): void {
  let anchor: XEl = del;
  // Leave inline wrappers the deletion ends at, so the inserted text is not hyperlinked / inside a simple field.
  for (;;) {
    const parent = anchor.parent!;
    const isLast = elements(parent).at(-1) === anchor;
    if (w.is(parent, 'fldSimple') || (isLast && w.is(parent, 'hyperlink', 'smartTag', 'customXml', 'ins', 'moveTo'))) anchor = parent;
    else if (isLast && w.is(parent, 'sdtContent') && w.is(parent.parent, 'sdt')) anchor = parent.parent as XEl;
    else break;
  }
  // An insertion cannot nest inside another insertion: split the existing w:ins after the anchor.
  const parent = anchor.parent!;
  if (w.is(parent, 'ins', 'moveTo')) {
    const idx = parent.children.indexOf(anchor);
    const tail = { ...parent, children: [] as XNode[], parent: null, attrs: parent.attrs } as XEl;
    setAttr(tail, w.n('id'), rev().id!);
    for (const c of parent.children.splice(idx + 1)) { c.parent = tail; tail.children.push(c); }
    insertAfter(parent, tail);
    anchor = parent;
  }
  const lines = toLines(replacement);
  if (!lines.length) return;
  const p = anchor.parent!;
  if (lines.length === 1 || !w.is(p, 'p')) {
    insertAfter(anchor, ...insRuns(w, lines[0]!, rPr, rev(), lines.slice(1)));
    return;
  }
  // Real paragraphs: [content up to the deletion + line 1 ¶ins] [line i ¶ins]… [line n + rest of the paragraph ¶original]
  const pPr = w.child(p, 'pPr');
  const freshPara = () => {
    const np = w.el('p');
    if (pPr) {
      const copy = clone(pPr, np);
      copy.children = copy.children.filter((c) => !(c.type === 'el' && w.is(c, 'sectPr', 'pPrChange')));
      const rp = w.child(copy, 'rPr');
      if (rp) rp.children = rp.children.filter((c) => !(c.type === 'el' && w.is(c, 'ins', 'del', 'moveFrom', 'moveTo')));
      np.children.push(copy);
    }
    markParagraph(w, np, 'ins', rev());
    return np;
  };
  insertAfter(anchor, ...insRuns(w, lines[0]!, rPr, rev()));
  const head = freshPara();
  const start = pPr ? p.children.indexOf(pPr) + 1 : 0;
  const cutAt = p.children.indexOf(anchor) + 2;
  for (const c of p.children.splice(start, cutAt - start)) { c.parent = head; head.children.push(c); }
  insertBefore(p, head);
  for (const line of lines.slice(1, -1)) {
    const mid = freshPara();
    for (const n of insRuns(w, line, rPr, rev())) { n.parent = mid; mid.children.push(n); }
    insertBefore(p, mid);
  }
  insertAt(p, pPr ? p.children.indexOf(pPr) + 1 : 0, ...insRuns(w, lines.at(-1)!, rPr, rev()));
}

// ───────────────────────── Package parts ─────────────────────────

function relTarget(rels: string, type: RegExp, baseDir: string): string | null {
  for (const m of rels.matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/g)) {
    const attrs = m[1]!;
    const t = /\bType\s*=\s*["']([^"']*)["']/.exec(attrs)?.[1];
    const target = /\bTarget\s*=\s*["']([^"']*)["']/.exec(attrs)?.[1];
    if (t && target && type.test(t) && !/TargetMode\s*=\s*["']External/.test(attrs)) return resolvePath(baseDir, decode(target));
  }
  return null;
}

function resolvePath(baseDir: string, target: string): string {
  const parts = (target.startsWith('/') ? target.slice(1) : baseDir + target).split('/');
  const out: string[] = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}

/** Elements that precede w:trackRevisions in CT_Settings. */
const SETTINGS_BEFORE = new Set(['writeProtection', 'view', 'zoom', 'removePersonalInformation', 'removeDateAndTime',
  'doNotDisplayPageBoundaries', 'displayBackgroundShape', 'printPostScriptOverText', 'printFractionalCharacterWidth',
  'printFormsData', 'embedTrueTypeFonts', 'embedSystemFonts', 'saveSubsetFonts', 'saveFormsData', 'mirrorMargins',
  'alignBordersAndEdges', 'bordersDoNotSurroundHeader', 'bordersDoNotSurroundFooter', 'gutterAtTop', 'hideSpellingErrors',
  'hideGrammaticalErrors', 'activeWritingStyle', 'proofState', 'formsDesign', 'attachedTemplate', 'linkStyles',
  'stylePaneFormatFilter', 'stylePaneSortMethod', 'documentType', 'mailMerge', 'revisionView']);

async function enableTrackRevisions(zip: JSZip, docPath: string): Promise<void> {
  const dir = docPath.replace(/[^/]+$/, '');
  const relsPath = `${dir}_rels/${docPath.slice(dir.length)}.rels`;
  const rels = await zip.file(relsPath)?.async('string');
  const settingsPath = rels ? relTarget(rels, SETTINGS_REL, dir) : null;
  const existing = settingsPath ? await zip.file(settingsPath)?.async('string') : undefined;
  if (settingsPath && existing !== undefined) {
    const root = parseXml(existing);
    const w = new W(wordPrefix(root));
    const settings = elements(root)[0]!;
    const tr = w.child(settings, 'trackRevisions');
    if (tr) {
      const v = getAttr(tr, w.n('val'));
      if (v === null || ['1', 'true', 'on'].includes(v)) return; // already on: leave the part untouched
      setAttr(tr, w.n('val'), null);
    } else {
      const el = w.el('trackRevisions', {}, [], true);
      const kids = elements(settings);
      let after: XEl | null = null;
      for (const k of kids) if (SETTINGS_BEFORE.has(w.local(k) ?? '')) after = k;
      settings.selfClosing = false;
      if (after) insertAfter(after, el);
      else insertAt(settings, kids[0] ? settings.children.indexOf(kids[0]) : settings.children.length, el);
    }
    zip.file(settingsPath, serialize(root));
    return;
  }
  // No settings part: create one and wire it into the package.
  const path = `${dir}settings.xml`;
  zip.file(path, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<w:settings xmlns:w="${W_NS[0]}"><w:trackRevisions/></w:settings>`);
  if (rels !== undefined) {
    let rid = 'rIdEduraSettings';
    while (rels.includes(`"${rid}"`)) rid += '1';
    zip.file(relsPath, rels.replace(/<\/(\w+:)?Relationships>\s*$/, (end) => `<Relationship Id="${rid}" `
      + 'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' + end));
  }
  const ct = await zip.file('[Content_Types].xml')?.async('string');
  if (ct !== undefined && !ct.includes(`PartName="/${path}"`)) {
    zip.file('[Content_Types].xml', ct.replace(/<\/(\w+:)?Types>\s*$/, (end) => `<Override PartName="/${path}" `
      + 'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' + end));
  }
}

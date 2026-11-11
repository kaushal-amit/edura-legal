/**
 * Phase 6 — Collaborative editor: Word import and export.
 *
 * Import: word/document.xml → ProseMirror JSON. Tracked changes come in as suggestions (`w:ins` →
 * suggestionInsert, `w:del` → suggestionDelete, with the Word author and date), Word comments come in as
 * comment threads anchored with Y.RelativePosition (replies and "done" state from commentsExtended.xml).
 *
 * Export: the Yjs document → .docx with real tracked changes (w:ins / w:del) for pending suggestions, Word
 * comments (threads, replies, resolved) at their anchors, and citation marks as footnotes.
 */
import {
  AlignmentType, BorderStyle, CommentRangeEnd, CommentRangeStart, CommentReference, DeletedTextRun, Document,
  FootnoteReferenceRun, HeadingLevel, InsertedTextRun, LevelFormat, Packer, Paragraph, Tab, TextRun,
  type ICommentOptions, type ParagraphChild,
} from 'docx';
import { XMLParser } from 'fast-xml-parser';
import JSZip from 'jszip';
import * as Y from 'yjs';
import {
  CITATION_MARK, SUGGESTION_DELETE_MARK, SUGGESTION_INSERT_MARK,
  type CitationMarkAttrs, type DocMarkJSON, type DocNodeJSON, type SuggestionAttrs,
} from '@edura/shared';
import { encodeRelPos, encodeYDoc, fragmentOf, loadYDoc, resolveRelPos, yDocFromContent, yDocText, yDocToJSON } from './model.js';

// ───────────────────────── Import ─────────────────────────

/** A comment found in the .docx, anchored to the imported document. */
export interface ImportedDocumentComment {
  /** Word comment id. */
  key: string;
  /** Word id of the thread root (replies), else null. */
  parentKey: string | null;
  author: string;
  date: string | null;
  body: string;
  resolved: boolean;
  quote: string;
  anchorStart: Buffer | null;
  anchorEnd: Buffer | null;
}

export interface ImportedDocument {
  title: string;
  content: DocNodeJSON[];
  /** gc:false Yjs state holding `content`. */
  state: Buffer;
  text: string;
  comments: ImportedDocumentComment[];
  /** Number of tracked changes imported as suggestions. */
  suggestions: number;
}

type XNode = Record<string, unknown>;
const COMMENT_ATTR = '__comment';

const parser = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', trimValues: false, parseTagValue: false,
  parseAttributeValue: false, processEntities: true, htmlEntities: false,
});

const local = (name: string) => name.slice(name.indexOf(':') + 1);
function tagOf(n: XNode): string | null {
  for (const k of Object.keys(n)) if (k !== ':@') return k;
  return null;
}
const kids = (n: XNode): XNode[] => { const t = tagOf(n); return t && Array.isArray(n[t]) ? (n[t] as XNode[]) : []; };
const attrs = (n: XNode): Record<string, string> => (n[':@'] as Record<string, string> | undefined) ?? {};
function attr(n: XNode, name: string): string | null {
  const a = attrs(n);
  for (const [k, v] of Object.entries(a)) if (local(k) === name) return v;
  return null;
}
const child = (n: XNode, name: string): XNode | undefined => kids(n).find((c) => local(tagOf(c) ?? '') === name);
function textOf(n: XNode): string {
  if ('#text' in n) return String(n['#text']);
  return kids(n).map(textOf).join('');
}
const isOn = (n: XNode | undefined): boolean => {
  if (!n) return false;
  const v = attr(n, 'val');
  return v === null || !/^(0|false|off|none)$/i.test(v);
};

interface Rev { id: string; author: string; date: string | null }
interface InlineCtx { ins: Rev | null; del: Rev | null; comments: Set<string> }

function suggestionMark(type: string, rev: Rev): DocMarkJSON {
  const a: SuggestionAttrs = { id: `docx-${rev.id}`, authorId: null, authorName: rev.author || 'Word', createdAt: rev.date ?? new Date(0).toISOString() };
  return { type, attrs: { ...a } };
}

function runMarks(rPr: XNode | undefined, ctx: InlineCtx): DocMarkJSON[] {
  const marks: DocMarkJSON[] = [];
  if (rPr) {
    if (isOn(child(rPr, 'b'))) marks.push({ type: 'bold' });
    if (isOn(child(rPr, 'i'))) marks.push({ type: 'italic' });
    const u = child(rPr, 'u');
    if (u && attr(u, 'val') !== 'none') marks.push({ type: 'underline' });
    if (isOn(child(rPr, 'strike')) || isOn(child(rPr, 'dstrike'))) marks.push({ type: 'strike' });
  }
  if (ctx.ins) marks.push(suggestionMark(SUGGESTION_INSERT_MARK, ctx.ins));
  if (ctx.del) marks.push(suggestionMark(SUGGESTION_DELETE_MARK, ctx.del));
  if (ctx.comments.size) marks.push({ type: COMMENT_ATTR, attrs: { ids: [...ctx.comments].sort().join(',') } });
  return marks;
}

const revOf = (n: XNode): Rev => ({ id: attr(n, 'id') ?? Math.random().toString(36).slice(2), author: attr(n, 'author') ?? '', date: attr(n, 'date') });

class DocxImporter {
  suggestions = new Set<string>();

  constructor(private numbering: Map<string, 'bullet' | 'ordered'>, private styles: Map<string, number>) {}

  inline(nodes: XNode[], ctx: InlineCtx, out: DocNodeJSON[]): void {
    for (const n of nodes) {
      const t = local(tagOf(n) ?? '');
      switch (t) {
        case 'r': {
          const rPr = child(n, 'rPr');
          const marks = runMarks(rPr, ctx);
          for (const c of kids(n)) {
            const ct = local(tagOf(c) ?? '');
            let text: string | null = null;
            if (ct === 't' || ct === 'delText') text = textOf(c);
            else if (ct === 'tab') text = '\t';
            else if (ct === 'noBreakHyphen') text = '-';
            else if (ct === 'br' || ct === 'cr') { out.push({ type: 'hardBreak' }); continue; }
            if (text) out.push(marks.length ? { type: 'text', text, marks: marks.map((m) => ({ ...m })) } : { type: 'text', text });
          }
          if (ctx.ins) this.suggestions.add(`i${ctx.ins.id}`);
          if (ctx.del) this.suggestions.add(`d${ctx.del.id}`);
          break;
        }
        case 'ins': case 'moveTo':
          this.inline(kids(n), { ...ctx, ins: revOf(n) }, out); break;
        case 'del': case 'moveFrom':
          this.inline(kids(n), { ...ctx, del: revOf(n) }, out); break;
        case 'commentRangeStart': { const id = attr(n, 'id'); if (id !== null) ctx.comments.add(id); break; }
        case 'commentRangeEnd': { const id = attr(n, 'id'); if (id !== null) ctx.comments.delete(id); break; }
        case 'hyperlink': case 'smartTag': case 'sdt': case 'sdtContent': case 'fldSimple': case 'customXml': case 'bdo': case 'dir':
          this.inline(kids(n), ctx, out); break;
        default: break;
      }
    }
  }

  paragraph(p: XNode, ctx: InlineCtx): { node: DocNodeJSON; list: 'bullet' | 'ordered' | null; level: number } {
    const pPr = child(p, 'pPr');
    const styleId = pPr ? attr(child(pPr, 'pStyle') ?? {}, 'val') : null;
    let heading = styleId ? this.styles.get(styleId) ?? null : null;
    if (heading === null && styleId) {
      const m = /^(?:heading|berschrift|titre)\s*(\d)$/i.exec(styleId);
      if (m) heading = Number(m[1]);
      else if (/^title$/i.test(styleId)) heading = 1;
    }
    const numPr = pPr ? child(pPr, 'numPr') : undefined;
    const numId = numPr ? attr(child(numPr, 'numId') ?? {}, 'val') : null;
    const level = numPr ? Number(attr(child(numPr, 'ilvl') ?? {}, 'val') ?? 0) || 0 : 0;
    const list = numId && numId !== '0' ? this.numbering.get(numId) ?? 'bullet' : null;
    const content: DocNodeJSON[] = [];
    this.inline(kids(p).filter((c) => local(tagOf(c) ?? '') !== 'pPr'), ctx, content);
    const merged = mergeText(content);
    const node: DocNodeJSON = heading && !list
      ? { type: 'heading', attrs: { level: Math.min(Math.max(heading, 1), 6) }, ...(merged.length ? { content: merged } : {}) }
      : { type: 'paragraph', ...(merged.length ? { content: merged } : {}) };
    return { node, list, level };
  }

  /** Body-level blocks, grouping list paragraphs into bullet / ordered lists. */
  blocks(nodes: XNode[], ctx: InlineCtx): DocNodeJSON[] {
    const out: DocNodeJSON[] = [];
    let list: DocNodeJSON | null = null;
    let listKind: 'bullet' | 'ordered' | null = null;
    const flush = () => { if (list) out.push(list); list = null; listKind = null; };
    const visit = (ns: XNode[]) => {
      for (const n of ns) {
        const t = local(tagOf(n) ?? '');
        if (t === 'p') {
          const { node, list: kind } = this.paragraph(n, ctx);
          if (kind) {
            if (!list || listKind !== kind) { flush(); list = { type: kind === 'bullet' ? 'bulletList' : 'orderedList', content: [] }; listKind = kind; }
            list.content!.push({ type: 'listItem', content: [node] });
          } else {
            flush();
            out.push(node);
          }
        } else if (t === 'tbl') {
          // Tables are flattened: one paragraph per cell paragraph (the editor has no table nodes).
          flush();
          for (const tr of kids(n).filter((c) => local(tagOf(c) ?? '') === 'tr')) {
            for (const tc of kids(tr).filter((c) => local(tagOf(c) ?? '') === 'tc')) visit(kids(tc));
          }
        } else if (t === 'sdt' || t === 'sdtContent' || t === 'customXml' || t === 'ins' || t === 'del') {
          visit(kids(n));
        } else if (t === 'commentRangeStart' || t === 'commentRangeEnd') {
          this.inline([n], ctx, []);
        }
      }
    };
    visit(nodes);
    flush();
    return out;
  }
}

function sameMarks(a: DocMarkJSON[] | undefined, b: DocMarkJSON[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/** Merges adjacent text nodes with identical marks. */
function mergeText(nodes: DocNodeJSON[]): DocNodeJSON[] {
  const out: DocNodeJSON[] = [];
  for (const n of nodes) {
    const prev = out[out.length - 1];
    if (n.type === 'text' && prev?.type === 'text' && sameMarks(prev.marks, n.marks)) prev.text = (prev.text ?? '') + (n.text ?? '');
    else out.push({ ...n });
  }
  return out;
}

function parseXml(xml: string | null | undefined): XNode[] {
  if (!xml) return [];
  try { return parser.parse(xml) as XNode[]; } catch { return []; }
}
const findAll = (nodes: XNode[], name: string): XNode[] => {
  const out: XNode[] = [];
  const walk = (ns: XNode[]) => { for (const n of ns) { if (local(tagOf(n) ?? '') === name) out.push(n); walk(kids(n)); } };
  walk(nodes);
  return out;
};

function numberingKinds(xml: string | null): Map<string, 'bullet' | 'ordered'> {
  const roots = parseXml(xml);
  const abstract = new Map<string, 'bullet' | 'ordered'>();
  for (const a of findAll(roots, 'abstractNum')) {
    const lvl = kids(a).find((c) => local(tagOf(c) ?? '') === 'lvl' && (attr(c, 'ilvl') ?? '0') === '0');
    const fmt = lvl ? attr(child(lvl, 'numFmt') ?? {}, 'val') : null;
    abstract.set(attr(a, 'abstractNumId') ?? '', fmt === 'bullet' || fmt === null ? 'bullet' : 'ordered');
  }
  const out = new Map<string, 'bullet' | 'ordered'>();
  for (const n of findAll(roots, 'num')) {
    const abs = attr(child(n, 'abstractNumId') ?? {}, 'val') ?? '';
    out.set(attr(n, 'numId') ?? '', abstract.get(abs) ?? 'bullet');
  }
  return out;
}

/** styleId → heading level (from w:outlineLvl or a "heading N" style name). */
function headingStyles(xml: string | null): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of findAll(parseXml(xml), 'style')) {
    if (attr(s, 'type') !== 'paragraph') continue;
    const id = attr(s, 'styleId');
    if (!id) continue;
    const name = attr(child(s, 'name') ?? {}, 'val') ?? '';
    const m = /^heading\s*(\d)$/i.exec(name);
    const pPr = child(s, 'pPr');
    const outline = pPr ? attr(child(pPr, 'outlineLvl') ?? {}, 'val') : null;
    if (m) out.set(id, Number(m[1]));
    else if (/^title$/i.test(name)) out.set(id, 1);
    else if (outline !== null && /^\d$/.test(outline) && Number(outline) < 6) out.set(id, Number(outline) + 1);
  }
  return out;
}

interface WordComment { id: string; author: string; date: string | null; body: string; paraId: string | null }

function wordComments(xml: string | null): WordComment[] {
  return findAll(parseXml(xml), 'comment').map((c) => {
    const paras = kids(c).filter((k) => local(tagOf(k) ?? '') === 'p');
    const last = paras[paras.length - 1];
    return {
      id: attr(c, 'id') ?? '',
      author: attr(c, 'author') ?? 'Word',
      date: attr(c, 'date'),
      body: paras.map((p) => findAll([p], 't').map(textOf).join('')).join('\n').trim(),
      paraId: last ? attr(last, 'paraId') : null,
    };
  });
}

/** paraId → { parent paraId, done } from commentsExtended.xml. */
function commentsExtended(xml: string | null): Map<string, { parent: string | null; done: boolean }> {
  const out = new Map<string, { parent: string | null; done: boolean }>();
  for (const e of findAll(parseXml(xml), 'commentEx')) {
    const id = attr(e, 'paraId');
    if (id) out.set(id, { parent: attr(e, 'paraIdParent'), done: attr(e, 'done') === '1' });
  }
  return out;
}

/** Strips the temporary comment attribute from the Y doc, returning each comment's anchor and quote. */
function extractCommentAnchors(doc: Y.Doc): Map<string, { start: Buffer; end: Buffer; quote: string }> {
  const found = new Map<string, { startType: Y.XmlText; startIndex: number; endType: Y.XmlText; endIndex: number; quote: string }>();
  const texts: Y.XmlText[] = [];
  const walk = (t: Y.XmlFragment | Y.XmlElement) => {
    for (const c of t.toArray()) {
      if (c instanceof Y.XmlText) texts.push(c);
      else if (c instanceof Y.XmlElement) walk(c);
    }
  };
  walk(fragmentOf(doc));
  for (const text of texts) {
    let offset = 0;
    for (const op of text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]) {
      const len = typeof op.insert === 'string' ? op.insert.length : 1;
      const ids = (op.attributes?.[COMMENT_ATTR] as { ids?: string } | undefined)?.ids;
      if (ids) {
        for (const id of ids.split(',')) {
          const f = found.get(id);
          const piece = typeof op.insert === 'string' ? op.insert : '';
          if (!f) found.set(id, { startType: text, startIndex: offset, endType: text, endIndex: offset + len, quote: piece });
          else { const sep = f.endType === text ? '' : ' '; f.endType = text; f.endIndex = offset + len; f.quote = `${f.quote}${sep}${piece}`; }
        }
      }
      offset += len;
    }
  }
  doc.transact(() => {
    for (const text of texts) {
      let offset = 0;
      for (const op of text.toDelta() as { insert: string; attributes?: Record<string, unknown> }[]) {
        const len = typeof op.insert === 'string' ? op.insert.length : 1;
        if (op.attributes?.[COMMENT_ATTR]) text.format(offset, len, { [COMMENT_ATTR]: null });
        offset += len;
      }
    }
  });
  const out = new Map<string, { start: Buffer; end: Buffer; quote: string }>();
  for (const [id, f] of found) {
    out.set(id, {
      start: encodeRelPos(f.startType as unknown as Y.AbstractType<unknown>, f.startIndex, 0),
      end: encodeRelPos(f.endType as unknown as Y.AbstractType<unknown>, f.endIndex, -1),
      quote: f.quote.slice(0, 2000),
    });
  }
  return out;
}

/** Parses a .docx into editor content, suggestions and anchored comments. */
export async function importDocumentDocx(buffer: Buffer, fileName = 'Imported document.docx'): Promise<ImportedDocument> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(buffer); } catch { throw new Error('The file is not a valid .docx document'); }
  const read = async (p: string) => (await zip.file(p)?.async('string')) ?? null;
  const main = await read('word/document.xml');
  if (!main) throw new Error('The file is not a valid .docx document (word/document.xml is missing)');
  const roots = parseXml(main);
  const body = findAll(roots, 'body')[0];
  if (!body) throw new Error('The .docx document has no body');

  const importer = new DocxImporter(numberingKinds(await read('word/numbering.xml')), headingStyles(await read('word/styles.xml')));
  let content = importer.blocks(kids(body), { ins: null, del: null, comments: new Set() });
  if (!content.length) content = [{ type: 'paragraph' }];

  const doc = yDocFromContent(content);
  const anchors = extractCommentAnchors(doc);
  const cleaned = yDocToJSON(doc).content ?? [];

  const wc = wordComments(await read('word/comments.xml'));
  const ext = commentsExtended(await read('word/commentsExtended.xml'));
  const byPara = new Map(wc.filter((c) => c.paraId).map((c) => [c.paraId!, c.id]));
  const comments: ImportedDocumentComment[] = wc.map((c) => {
    const e = c.paraId ? ext.get(c.paraId) : undefined;
    const parentKey = e?.parent ? byPara.get(e.parent) ?? null : null;
    const a = anchors.get(c.id);
    return {
      key: c.id, parentKey, author: c.author, date: c.date, body: c.body || '(empty comment)', resolved: !!e?.done,
      quote: a?.quote ?? '', anchorStart: parentKey ? null : a?.start ?? null, anchorEnd: parentKey ? null : a?.end ?? null,
    };
  });

  const title = fileName.replace(/\.docx$/i, '').trim().slice(0, 300) || 'Imported document';
  return { title, content: cleaned, state: encodeYDoc(doc), text: yDocText(doc), comments, suggestions: importer.suggestions.size };
}

// ───────────────────────── Export ─────────────────────────

export interface ExportCommentInput {
  id: string;
  threadId: string | null;
  authorName: string;
  body: string;
  resolved: boolean;
  createdAt: Date | string;
  anchorStart: Buffer | null;
  anchorEnd: Buffer | null;
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

interface Boundary { starts: number[]; ends: number[] }

class DocxExporter {
  private revId = 1;
  private revIds = new Map<string, number>();
  private footnoteId = 1;
  footnotes: Record<number, { children: Paragraph[] }> = {};
  private olInstance = 0;
  /** XmlText → offset → comment numbers starting / ending there. */
  boundaries = new Map<Y.XmlText, Map<number, Boundary>>();
  /** Comments whose anchor could not be resolved get their reference at the end. */
  orphans: number[] = [];

  private rev(id: string): number {
    let n = this.revIds.get(id);
    if (!n) { n = this.revId++; this.revIds.set(id, n); }
    return n;
  }

  addBoundary(text: Y.XmlText, index: number, kind: 'start' | 'end', n: number): void {
    let m = this.boundaries.get(text);
    if (!m) { m = new Map(); this.boundaries.set(text, m); }
    let b = m.get(index);
    if (!b) { b = { starts: [], ends: [] }; m.set(index, b); }
    (kind === 'start' ? b.starts : b.ends).push(n);
  }

  private markers(b: Boundary | undefined): ParagraphChild[] {
    if (!b) return [];
    const out: ParagraphChild[] = [];
    for (const n of b.ends) {
      out.push(new CommentRangeEnd(n));
      out.push(new TextRun({ children: [new CommentReference(n)] }));
    }
    for (const n of b.starts) out.push(new CommentRangeStart(n));
    return out;
  }

  private run(text: string, attrs: Record<string, unknown> | undefined): ParagraphChild[] {
    const a = attrs ?? {};
    if (a[CITATION_MARK]) {
      const c = a[CITATION_MARK] as Partial<CitationMarkAttrs>;
      const id = this.footnoteId++;
      const where = c.label || 'Source';
      this.footnotes[id] = { children: [new Paragraph({ children: [new TextRun(`[${c.index ?? id}] ${where}${c.quote ? `: "${String(c.quote).replace(/\s+/g, ' ').trim()}"` : ''}`)] })] };
      return [new FootnoteReferenceRun(id)];
    }
    const style = { bold: !!a.bold, italics: !!a.italic, underline: a.underline ? {} : undefined, strike: !!a.strike, font: a.code ? 'Consolas' : undefined };
    const ins = a[SUGGESTION_INSERT_MARK] as Partial<SuggestionAttrs> | undefined;
    const del = a[SUGGESTION_DELETE_MARK] as Partial<SuggestionAttrs> | undefined;
    const pieces = text.split('\t');
    const out: ParagraphChild[] = [];
    pieces.forEach((t, i) => {
      if (!t) { /* empty piece between tabs */ } else if (del) {
        out.push(new DeletedTextRun({ text: t, ...style, id: this.rev(`d:${del.id}`), author: del.authorName || 'Edura', date: del.createdAt || new Date().toISOString() }));
      } else if (ins) {
        out.push(new InsertedTextRun({ text: t, ...style, id: this.rev(`i:${ins.id}`), author: ins.authorName || 'Edura', date: ins.createdAt || new Date().toISOString() }));
      } else {
        out.push(new TextRun({ text: t, ...style }));
      }
      if (i < pieces.length - 1) out.push(new TextRun({ children: [new Tab()] }));
    });
    return out;
  }

  inline(el: Y.XmlElement): ParagraphChild[] {
    const out: ParagraphChild[] = [];
    for (const c of el.toArray()) {
      if (c instanceof Y.XmlText) {
        const bounds = this.boundaries.get(c);
        let offset = 0;
        out.push(...this.markers(bounds?.get(0)));
        for (const op of c.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
          if (typeof op.insert !== 'string') continue;
          const s = op.insert;
          // Split the op at any comment boundary inside it.
          const cuts = bounds ? [...bounds.keys()].filter((k) => k > offset && k < offset + s.length).sort((x, y) => x - y) : [];
          let prev = offset;
          for (const cut of [...cuts, offset + s.length]) {
            const piece = s.slice(prev - offset, cut - offset);
            if (piece) out.push(...this.run(piece, op.attributes));
            out.push(...this.markers(bounds?.get(cut)));
            prev = cut;
          }
          offset += s.length;
        }
      } else if (c instanceof Y.XmlElement) {
        if (c.nodeName === 'hardBreak') out.push(new TextRun({ break: 1 }));
        else out.push(...this.inline(c));
      }
    }
    return out;
  }

  blocks(nodes: (Y.XmlElement | Y.XmlText)[], ctx: { list?: { kind: 'bullet' | 'ordered'; level: number; instance: number }; quote?: boolean } = {}): Paragraph[] {
    const out: Paragraph[] = [];
    for (const n of nodes) {
      if (!(n instanceof Y.XmlElement)) continue;
      switch (n.nodeName) {
        case 'paragraph': case 'heading': case 'codeBlock': {
          const level = Number(n.getAttribute('level') ?? 1);
          out.push(new Paragraph({
            children: this.inline(n),
            ...(n.nodeName === 'heading' ? { heading: HEADINGS[Math.min(Math.max(level, 1), 6) - 1] } : {}),
            ...(ctx.list?.kind === 'bullet' ? { bullet: { level: ctx.list.level } } : {}),
            ...(ctx.list?.kind === 'ordered' ? { numbering: { reference: 'edura-ordered', level: ctx.list.level, instance: ctx.list.instance } } : {}),
            ...(ctx.quote ? { indent: { left: 720 }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: 'BBBBBB', space: 8 } } } : {}),
            ...(n.nodeName === 'codeBlock' ? { style: 'Code' } : {}),
          }));
          if (ctx.list) ctx = { ...ctx, list: { ...ctx.list } }; // later paragraphs in the same item continue the item
          break;
        }
        case 'bulletList': case 'orderedList': {
          const kind = n.nodeName === 'bulletList' ? 'bullet' : 'ordered';
          const level = ctx.list ? Math.min(ctx.list.level + 1, 8) : 0;
          const instance = kind === 'ordered' && !ctx.list ? ++this.olInstance : ctx.list?.instance ?? ++this.olInstance;
          for (const item of n.toArray()) {
            if (item instanceof Y.XmlElement) out.push(...this.blocks(item.toArray() as Y.XmlElement[], { ...ctx, list: { kind, level, instance } }));
          }
          break;
        }
        case 'blockquote':
          out.push(...this.blocks(n.toArray() as Y.XmlElement[], { ...ctx, quote: true }));
          break;
        case 'horizontalRule':
          out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'auto', space: 1 } }, children: [] }));
          break;
        default:
          out.push(...this.blocks(n.toArray() as Y.XmlElement[], ctx));
      }
    }
    return out;
  }
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || 'E';
}

/** Builds a .docx from the stored Yjs state, with tracked changes for suggestions and Word comments. */
export async function exportDocumentDocx(a: {
  title: string; state: Buffer | Uint8Array | null; comments?: ExportCommentInput[];
}): Promise<Buffer> {
  const doc = loadYDoc(a.state);
  const ex = new DocxExporter();
  const roots = (a.comments ?? []).filter((c) => !c.threadId);
  const replies = (a.comments ?? []).filter((c) => c.threadId);
  const number = new Map<string, number>();
  let next = 0;
  for (const c of [...roots, ...replies]) number.set(c.id, next++);

  // Comment ranges: replies share their root's range (as Word does).
  for (const root of roots) {
    const ids = [root, ...replies.filter((r) => r.threadId === root.id)].map((c) => number.get(c.id)!);
    const s = resolveRelPos(doc, root.anchorStart);
    const e = resolveRelPos(doc, root.anchorEnd);
    if (s && e && s.type instanceof Y.XmlText && e.type instanceof Y.XmlText) {
      for (const n of ids) { ex.addBoundary(s.type, s.index, 'start', n); ex.addBoundary(e.type, e.index, 'end', n); }
    } else {
      ex.orphans.push(...ids);
    }
  }
  for (const r of replies) if (!roots.some((x) => x.id === r.threadId)) ex.orphans.push(number.get(r.id)!);

  const body = ex.blocks(fragmentOf(doc).toArray() as Y.XmlElement[]);
  if (ex.orphans.length) {
    body.push(new Paragraph({ children: ex.orphans.flatMap((n) => [new CommentRangeStart(n), new CommentRangeEnd(n), new TextRun({ children: [new CommentReference(n)] })]) }));
  }
  if (!body.length) body.push(new Paragraph({ children: [] }));

  const commentOptions: ICommentOptions[] = [...roots, ...replies].map((c) => ({
    id: number.get(c.id)!,
    author: c.authorName || 'Edura',
    initials: initials(c.authorName || 'Edura'),
    date: new Date(c.createdAt),
    children: c.body.split('\n').map((line) => new Paragraph({ children: [new TextRun(line)] })),
    ...(c.threadId && number.has(c.threadId) ? { parentId: number.get(c.threadId)! } : {}),
    resolved: c.threadId ? roots.find((r) => r.id === c.threadId)?.resolved ?? false : c.resolved,
  }));

  const document = new Document({
    title: a.title,
    creator: 'Edura Legal',
    features: { trackRevisions: true },
    comments: { children: commentOptions },
    footnotes: ex.footnotes,
    numbering: {
      config: [{
        reference: 'edura-ordered',
        levels: Array.from({ length: 9 }, (_, level) => ({
          level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
        })),
      }],
    },
    sections: [{ children: body }],
  });
  return Packer.toBuffer(document);
}

/** Convenience for tests: the text of a .docx body including tracked insertions, excluding deletions. */
export function stateText(state: Buffer | Uint8Array | null): string {
  return yDocText(loadYDoc(state));
}

export const _test = { mergeText, numberingKinds, headingStyles };
export { encodeYDoc };

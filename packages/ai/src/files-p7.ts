// Phase 7 F1: generate .xlsx / .pptx / .pdf files from an Assist answer or draft, a grid, or an agent output.
// Pure functions (no model call, no database): markdown (with [[c:n]] citation markers) and/or a table in, a Buffer out.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import PptxGenJS from 'pptxgenjs';
import * as XLSX from 'xlsx';
import { marked, type Token, type Tokens } from 'marked';
import { EXPORT_MAX_COLS, EXPORT_MAX_ROWS, type Citation, type ExportFormat, type ExportTable } from '@edura/shared';
import { citationLabel } from './docx.js';
import { createUnicodeFonts, FontSubsetError, needsUnicode, saveWithFontGuard, type UnicodeFonts } from './pdf-fonts.js';

export interface GenerateInput {
  title: string;
  markdown?: string;
  table?: ExportTable | null;
  citations?: Citation[];
  includeCitations?: boolean;
}

const MARKER = /\s?\[\[c:(\d+)\]\]/g;

/** `[[c:3]]` becomes `[3]` (kept) or is removed. */
function markers(text: string, keep: boolean): string {
  return text.replace(MARKER, (_m, n) => (keep ? ` [${n}]` : ''));
}

function inlineText(tokens: Token[] | undefined, raw = ''): string {
  if (!tokens?.length) return raw;
  return tokens.map((t) => {
    switch (t.type) {
      case 'text': case 'escape': case 'codespan': return (t as Tokens.Text).text ?? t.raw;
      case 'br': return '\n';
      case 'image': return (t as Tokens.Image).text ?? '';
      default: return 'tokens' in t && (t as { tokens?: Token[] }).tokens ? inlineText((t as { tokens?: Token[] }).tokens) : t.raw;
    }
  }).join('').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'table'; header: string[]; rows: string[][] }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; text: string };

/** Flattens markdown into the few block kinds the generators lay out. Citation markers are kept in the text. */
export function markdownBlocks(markdown: string): Block[] {
  const out: Block[] = [];
  const walk = (tokens: Token[]) => {
    for (const t of tokens) {
      switch (t.type) {
        case 'heading': out.push({ kind: 'heading', level: (t as Tokens.Heading).depth, text: inlineText((t as Tokens.Heading).tokens, t.raw).trim() }); break;
        case 'paragraph': {
          const text = inlineText((t as Tokens.Paragraph).tokens, t.raw).trim();
          if (text) out.push({ kind: 'paragraph', text });
          break;
        }
        case 'list': {
          const l = t as Tokens.List;
          const items = l.items.map((i) => inlineText(i.tokens.flatMap((x) => ('tokens' in x && x.type !== 'list' ? (x as Tokens.Text).tokens ?? [x] : x.type === 'list' ? [] : [x])), i.text).trim()).filter(Boolean);
          if (items.length) out.push({ kind: 'list', ordered: l.ordered, items });
          break;
        }
        case 'table': {
          const tb = t as Tokens.Table;
          out.push({ kind: 'table', header: tb.header.map((c) => inlineText(c.tokens, c.text)), rows: tb.rows.map((r) => r.map((c) => inlineText(c.tokens, c.text))) });
          break;
        }
        case 'code': out.push({ kind: 'code', text: (t as Tokens.Code).text }); break;
        case 'blockquote': out.push({ kind: 'quote', text: inlineText((t as Tokens.Blockquote).tokens, t.raw).replace(/^>\s?/gm, '').trim() }); break;
        default: break;
      }
    }
  };
  walk(marked.lexer(markdown ?? '', { gfm: true }));
  return out;
}

function usedCitations(markdown: string, all: Citation[] | undefined): Citation[] {
  if (!all?.length) return [];
  const used = new Set([...markdown.matchAll(/\[\[c:(\d+)\]\]/g)].map((m) => Number(m[1])));
  return all.filter((c) => used.has(c.index)).sort((a, b) => a.index - b.index);
}

const safeName = (s: string, max = 31): string => (s.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim() || 'Sheet').slice(0, max);

// ───────────────────────── Excel ─────────────────────────

function sheetFromRows(aoa: (string | number | null)[][]): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const widths: number[] = [];
  for (const r of aoa.slice(0, 200)) r.forEach((c, i) => { widths[i] = Math.min(60, Math.max(widths[i] ?? 8, String(c ?? '').split('\n')[0]!.length + 2)); });
  ws['!cols'] = widths.map((wch) => ({ wch }));
  if (aoa.length > 1 && aoa[0]!.length) ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 1, c: aoa[0]!.length - 1 } }) };
  return ws;
}

/** Numbers stay numbers so the spreadsheet is usable; everything else is text. */
function cellValue(v: string | null | undefined): string | number | null {
  if (v == null || v === '') return null;
  const t = v.trim();
  if (/^-?\d{1,15}(\.\d+)?$/.test(t) && !/^0\d/.test(t)) return Number(t);
  return v;
}

export function generateXlsx(input: GenerateInput): Buffer {
  const wb = XLSX.utils.book_new();
  const names = new Set<string>();
  const add = (title: string, ws: XLSX.WorkSheet) => {
    let name = safeName(title);
    for (let i = 2; names.has(name.toLowerCase()); i++) name = `${safeName(title, 28)} ${i}`;
    names.add(name.toLowerCase());
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  const keep = false;
  if (input.table) {
    const cols = input.table.columns.slice(0, EXPORT_MAX_COLS);
    const rows = input.table.rows.slice(0, EXPORT_MAX_ROWS).map((r) => cols.map((_, i) => cellValue(r[i])));
    add(input.table.title || input.title, sheetFromRows([cols, ...rows]));
  }
  const blocks = input.markdown ? markdownBlocks(markers(input.markdown, keep)) : [];
  let n = 0;
  for (const b of blocks) {
    if (b.kind !== 'table') continue;
    n++;
    add(`Table ${n}`, sheetFromRows([b.header, ...b.rows.map((r) => b.header.map((_, i) => cellValue(r[i])))]));
  }
  const textBlocks = blocks.filter((b) => b.kind !== 'table');
  if (textBlocks.length && (!input.table || n === 0)) {
    const lines: string[][] = [[input.title]];
    for (const b of textBlocks) {
      if (b.kind === 'heading') lines.push([''], [b.text]);
      else if (b.kind === 'paragraph' || b.kind === 'quote' || b.kind === 'code') lines.push([b.text]);
      else if (b.kind === 'list') b.items.forEach((it, i) => lines.push([`${b.ordered ? `${i + 1}.` : '-'} ${it}`]));
    }
    const ws = XLSX.utils.aoa_to_sheet(lines);
    ws['!cols'] = [{ wch: 110 }];
    add('Content', ws);
  }
  if (!wb.SheetNames.length) add('Sheet1', XLSX.utils.aoa_to_sheet([[input.title]]));
  const cites = input.includeCitations === false ? [] : usedCitations(input.markdown ?? '', input.citations);
  if (cites.length) {
    add('Sources', sheetFromRows([['#', 'Source', 'Quote'], ...cites.map((c) => [String(c.index), citationLabel(c).split(': "')[0]!, c.quote ?? ''])]));
  }
  wb.Props = { Title: input.title.slice(0, 200), Author: 'Edura' };
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

// ───────────────────────── PowerPoint ─────────────────────────

export interface SlideOutline { title: string; bullets: string[]; table?: { header: string[]; rows: string[][] } }

const MAX_BULLETS = 6;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Slide outline from markdown: each heading starts a slide; its paragraphs and list items become bullets; a table gets its own slide. */
export function markdownToOutline(title: string, markdown: string, table?: ExportTable | null): SlideOutline[] {
  const blocks = markdownBlocks(markers(markdown ?? '', true));
  const slides: SlideOutline[] = [];
  let cur = null as SlideOutline | null;
  const start = (t: string) => { cur = { title: clip(t, 90), bullets: [] }; slides.push(cur); };
  const push = (text: string) => {
    if (!cur || cur.bullets.length >= MAX_BULLETS) start(cur ? `${cur.title.replace(/ \(cont\.\)$/, '')} (cont.)` : title);
    cur!.bullets.push(clip(text.replace(/\s+/g, ' ').trim(), 220));
  };
  for (const b of blocks) {
    if (b.kind === 'heading') { start(b.text); continue; }
    if (b.kind === 'table') { slides.push({ title: cur?.title ?? title, bullets: [], table: { header: b.header, rows: b.rows.slice(0, 12) } }); continue; }
    if (b.kind === 'list') { b.items.forEach(push); continue; }
    // A long paragraph becomes one bullet per sentence (at most three) so slides stay readable.
    const sentences = b.text.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/).filter(Boolean);
    (sentences.length > 1 ? sentences.slice(0, 3) : [b.text]).forEach(push);
  }
  if (table) slides.push({ title: table.title || title, bullets: [], table: { header: table.columns.slice(0, 8), rows: table.rows.slice(0, 12).map((r) => table.columns.slice(0, 8).map((_, i) => r[i] ?? '')) } });
  return slides.filter((s) => s.bullets.length || s.table);
}

export async function generatePptx(input: GenerateInput): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = input.title;
  pptx.author = 'Edura';
  const FONT = 'Calibri';
  const ACCENT = '1F3A5F';
  const title = pptx.addSlide();
  title.background = { color: ACCENT };
  title.addText(clip(input.title, 120), { x: 0.7, y: 2.4, w: 11.9, h: 1.6, fontFace: FONT, fontSize: 38, bold: true, color: 'FFFFFF', valign: 'middle' });
  title.addText(new Date().toISOString().slice(0, 10), { x: 0.7, y: 4.2, w: 6, h: 0.5, fontFace: FONT, fontSize: 16, color: 'C9D6E8' });
  const outline = markdownToOutline(input.title, input.markdown ?? '', input.table);
  for (const s of outline) {
    const slide = pptx.addSlide();
    slide.addText(s.title, { x: 0.6, y: 0.35, w: 12.1, h: 0.9, fontFace: FONT, fontSize: 28, bold: true, color: ACCENT, valign: 'middle' });
    slide.addShape(pptx.ShapeType.rect, { x: 0.6, y: 1.25, w: 12.1, h: 0.04, fill: { color: ACCENT }, line: { color: ACCENT, width: 0 } });
    if (s.table) {
      const head = s.table.header.map((h) => ({ text: clip(h, 40), options: { bold: true, color: 'FFFFFF', fill: { color: ACCENT }, fontFace: FONT, fontSize: 12 } }));
      const body = s.table.rows.map((r) => s.table!.header.map((_, i) => ({ text: clip(r[i] ?? '', 120), options: { fontFace: FONT, fontSize: 11 } })));
      slide.addTable([head, ...body], { x: 0.6, y: 1.5, w: 12.1, border: { type: 'solid', color: 'BBBBBB', pt: 0.5 }, autoPage: false });
    } else {
      slide.addText(s.bullets.map((b) => ({ text: b, options: { bullet: true, breakLine: true } })), {
        x: 0.7, y: 1.5, w: 11.9, h: 5.2, fontFace: FONT, fontSize: 20, color: '222222', valign: 'top', paraSpaceAfter: 10,
      });
    }
  }
  const cites = input.includeCitations === false ? [] : usedCitations(input.markdown ?? '', input.citations);
  if (cites.length) {
    for (let i = 0; i < cites.length; i += 8) {
      const slide = pptx.addSlide();
      slide.addText(i === 0 ? 'Sources' : 'Sources (cont.)', { x: 0.6, y: 0.35, w: 12.1, h: 0.9, fontFace: FONT, fontSize: 28, bold: true, color: ACCENT });
      slide.addText(cites.slice(i, i + 8).map((c) => ({ text: `[${c.index}] ${clip(citationLabel(c), 230)}`, options: { breakLine: true } })), {
        x: 0.7, y: 1.5, w: 11.9, h: 5.2, fontFace: FONT, fontSize: 13, color: '333333', valign: 'top', paraSpaceAfter: 6,
      });
    }
  }
  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.from(out as Buffer);
}

// ───────────────────────── PDF ─────────────────────────

/** Standard PDF fonts only cover WinAnsi: map common punctuation, replace the rest. */
export function winAnsi(s: string): string {
  return s
    .replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/•/g, '-')
    .replace(/ /g, ' ').replace(/[ -​ ]/g, ' ').replace(/\t/g, '    ')
    .replace(/[^\n\x20-\x7e\xa1-\xff]/g, '?');
}

const PAGE = { w: 595.28, h: 841.89, margin: 56 };

/** Text outside WinAnsi is printed with embedded Noto Sans subsets; if fontkit cannot subset a face, the PDF is rebuilt with the standard fonts (non-Latin characters become '?'). */
export async function generatePdf(input: GenerateInput): Promise<Buffer> {
  try {
    return await buildPdf(input, true);
  } catch (e) {
    // A font that cannot be subset (or embedded) degrades to the standard fonts instead of failing the export.
    if (e instanceof FontSubsetError || needsUnicode(input.title + (input.markdown ?? ''))) return buildPdf(input, false);
    throw e;
  }
}

async function buildPdf(input: GenerateInput, unicode: boolean): Promise<Buffer> {
  const doc = await PDFDocument.create();
  // Phase 8 — I (Q10): text outside WinAnsi (Arabic, Cyrillic, Greek, CJK, ...) is printed with embedded Noto Sans subsets.
  const allText = [input.title, input.markdown ?? '', ...(input.table ? [input.table.title, ...input.table.columns, ...input.table.rows.flat()] : []), ...(input.citations ?? []).map((c) => citationLabel(c))].join('\n');
  const uf: UnicodeFonts | null = unicode && needsUnicode(allText) ? await createUnicodeFonts(doc, allText) : null;
  doc.setTitle((uf ? input.title : winAnsi(input.title)).slice(0, 200));
  doc.setAuthor('Edura');
  doc.setProducer('Edura');
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const width = PAGE.w - PAGE.margin * 2;
  let page: PDFPage = doc.addPage([PAGE.w, PAGE.h]);
  let y = PAGE.h - PAGE.margin;
  const ensure = (h: number) => {
    if (y - h < PAGE.margin) { page = doc.addPage([PAGE.w, PAGE.h]); y = PAGE.h - PAGE.margin; }
  };
  const norm = (t: string) => (uf ? uf.normalise(t) : winAnsi(t));
  const measure = (t: string, font: PDFFont, size: number) => (uf ? uf.width(t, size, font === bold) : font.widthOfTextAtSize(t, size));
  /** Draws one line; right-to-left lines are right-aligned to `rightEdge`. */
  const drawLine = (line: string, o: { x: number; rightEdge: number; y: number; size: number; font: PDFFont; color: [number, number, number] }) => {
    if (uf) {
      const x = uf.isRtl(line) ? o.rightEdge - uf.width(line, o.size, o.font === bold) : o.x;
      uf.draw(page, line, { x, y: o.y, size: o.size, bold: o.font === bold, color: o.color });
    } else {
      page.drawText(line, { x: o.x, y: o.y, size: o.size, font: o.font, color: rgb(...o.color) });
    }
  };
  const wrap = (text: string, font: PDFFont, size: number, maxW: number): string[] => {
    const lines: string[] = [];
    for (const para of norm(text).split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        let w = word;
        while (measure(w, font, size) > maxW && w.length > 1) {
          let cut = w.length - 1;
          while (cut > 1 && measure(w.slice(0, cut), font, size) > maxW) cut--;
          if (line) { lines.push(line); line = ''; }
          lines.push(w.slice(0, cut));
          w = w.slice(cut);
        }
        const next = line ? `${line} ${w}` : w;
        if (measure(next, font, size) > maxW && line) { lines.push(line); line = w; } else line = next;
      }
      lines.push(line);
    }
    return lines;
  };
  const write = (text: string, o: { font?: PDFFont; size?: number; indent?: number; gap?: number; color?: [number, number, number] } = {}) => {
    const font = o.font ?? reg;
    const size = o.size ?? 11;
    const lead = size * 1.4;
    for (const line of wrap(text, font, size, width - (o.indent ?? 0))) {
      ensure(lead);
      y -= lead;
      if (line) drawLine(line, { x: PAGE.margin + (o.indent ?? 0), rightEdge: PAGE.margin + width, y, size, font, color: o.color ?? [0.1, 0.1, 0.1] });
    }
    y -= o.gap ?? 6;
  };

  write(input.title, { font: bold, size: 20, gap: 4, color: [0.12, 0.23, 0.37] });
  write(new Date().toISOString().slice(0, 10), { size: 9, gap: 14, color: [0.45, 0.45, 0.45] });
  const blocks = markdownBlocks(markers(input.markdown ?? '', true));
  if (input.table) blocks.push({ kind: 'heading', level: 2, text: input.table.title }, { kind: 'table', header: input.table.columns.slice(0, 8), rows: input.table.rows.slice(0, 300).map((r) => input.table!.columns.slice(0, 8).map((_, i) => r[i] ?? '')) });
  for (const b of blocks) {
    switch (b.kind) {
      case 'heading': write(b.text, { font: bold, size: b.level <= 1 ? 16 : b.level === 2 ? 14 : 12, gap: 5, color: [0.12, 0.23, 0.37] }); break;
      case 'paragraph': write(b.text); break;
      case 'quote': write(b.text, { indent: 14, color: [0.35, 0.35, 0.35] }); break;
      case 'code': write(b.text, { font: mono, size: 9, indent: 8, color: [0.2, 0.2, 0.2] }); break;
      case 'list': b.items.forEach((it, i) => write(`${b.ordered ? `${i + 1}.` : '-'} ${it}`, { indent: 12, gap: 3 })); y -= 4; break;
      case 'table': {
        const cols = Math.max(1, b.header.length);
        const cw = width / cols;
        const row = (cells: string[], f: PDFFont, shade: boolean) => {
          const lines = cells.map((c) => wrap(c, f, 9, cw - 6).slice(0, 8));
          const h = Math.max(...lines.map((l) => l.length)) * 12 + 6;
          ensure(h);
          if (shade) page.drawRectangle({ x: PAGE.margin, y: y - h, width, height: h, color: rgb(0.92, 0.94, 0.97) });
          lines.forEach((ls, ci) => ls.forEach((l, li) => drawLine(l, { x: PAGE.margin + ci * cw + 3, rightEdge: PAGE.margin + (ci + 1) * cw - 3, y: y - 11 - li * 12, size: 9, font: f, color: [0.1, 0.1, 0.1] })));
          page.drawLine({ start: { x: PAGE.margin, y: y - h }, end: { x: PAGE.margin + width, y: y - h }, thickness: 0.4, color: rgb(0.75, 0.75, 0.75) });
          y -= h;
        };
        row(b.header, bold, true);
        for (const r of b.rows) row(b.header.map((_, i) => r[i] ?? ''), reg, false);
        y -= 8;
        break;
      }
    }
  }
  const cites = input.includeCitations === false ? [] : usedCitations(input.markdown ?? '', input.citations);
  if (cites.length) {
    y -= 6;
    write('Sources', { font: bold, size: 13, gap: 4, color: [0.12, 0.23, 0.37] });
    for (const c of cites) write(`[${c.index}] ${citationLabel(c)}`, { size: 9, indent: 4, gap: 3 });
  }
  const pages = doc.getPages();
  pages.forEach((p, i) => p.drawText(`${i + 1} / ${pages.length}`, { x: PAGE.w / 2 - 15, y: 28, size: 8, font: reg, color: rgb(0.5, 0.5, 0.5) }));
  return Buffer.from(uf ? await saveWithFontGuard(doc) : await doc.save());
}

// ───────────────────────── Entry point ─────────────────────────

export async function generateFile(format: ExportFormat, input: GenerateInput): Promise<Buffer> {
  switch (format) {
    case 'xlsx': return generateXlsx(input);
    case 'pptx': return generatePptx(input);
    case 'pdf': return generatePdf(input);
  }
}

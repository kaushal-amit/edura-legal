import {
  AlignmentType, BorderStyle, Document, ExternalHyperlink, Footer, FootnoteReferenceRun, HeadingLevel, LevelFormat, Packer,
  PageNumber, Paragraph, ShadingType, Table, TableCell, TableRow, TextRun, WidthType,
  type ParagraphChild,
} from 'docx';
import { marked, type Token, type Tokens } from 'marked';
import { DEFAULT_DOCX_FORMATTING, type Citation, type DocxFormatting } from '@edura/shared';
import { currentExportContext, exportDefaultsFor } from './office-p8/prefs.js';
import { applyDocxTemplate } from './office-p8/template.js';

/** Private-use sentinels so citation markers survive markdown lexing untouched. */
const OPEN = '\uE000';
const CLOSE = '\uE001';
const SENTINEL_RE = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g');

interface Style { bold?: boolean; italics?: boolean; strike?: boolean; code?: boolean }

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

export function citationLabel(c: Citation): string {
  const t = c.target;
  const where = t.kind === 'file' ? `${t.fileName}${t.page ? `, p. ${t.page}` : ''}` : `${t.title} (${t.url})`;
  return c.quote ? `${where}: "${c.quote.replace(/\s+/g, ' ').trim()}"` : where;
}

class DocBuilder {
  footnotes: Record<number, { children: Paragraph[] }> = {};
  private nextFootnote = 1;
  private olInstance = 0;
  readonly used = new Set<number>();

  constructor(private citations: Map<number, Citation>, private includeCitations: boolean, private paraAfter = 120) {}

  private citationRuns(index: number): ParagraphChild[] {
    const c = this.citations.get(index);
    if (!this.includeCitations || !c) return [];
    this.used.add(index);
    const id = this.nextFootnote++;
    this.footnotes[id] = { children: [new Paragraph({ children: [new TextRun({ text: `[${index}] ${citationLabel(c)}` })] })] };
    return [new FootnoteReferenceRun(id)];
  }

  private textRuns(text: string, style: Style): ParagraphChild[] {
    const out: ParagraphChild[] = [];
    let last = 0;
    const decoded = decodeEntities(text);
    for (const m of decoded.matchAll(SENTINEL_RE)) {
      const before = decoded.slice(last, m.index).replace(/[ \t]+$/, this.includeCitations ? '' : ' ');
      if (before) out.push(this.run(before, style));
      out.push(...this.citationRuns(Number(m[1])));
      last = m.index! + m[0].length;
    }
    const rest = decoded.slice(last);
    if (rest) out.push(this.run(rest, style));
    return out;
  }

  private run(text: string, s: Style): TextRun {
    return new TextRun({ text, bold: s.bold, italics: s.italics, strike: s.strike, ...(s.code ? { font: 'Consolas' } : {}) });
  }

  inline(tokens: Token[] | undefined, style: Style = {}): ParagraphChild[] {
    const out: ParagraphChild[] = [];
    for (const t of tokens ?? []) {
      switch (t.type) {
        case 'strong': out.push(...this.inline((t as Tokens.Strong).tokens, { ...style, bold: true })); break;
        case 'em': out.push(...this.inline((t as Tokens.Em).tokens, { ...style, italics: true })); break;
        case 'del': out.push(...this.inline((t as Tokens.Del).tokens, { ...style, strike: true })); break;
        case 'codespan': out.push(...this.textRuns((t as Tokens.Codespan).text, { ...style, code: true })); break;
        case 'br': out.push(new TextRun({ text: '', break: 1 })); break;
        case 'link': {
          const l = t as Tokens.Link;
          const label = (l.tokens?.length ? this.plain(l.tokens) : l.text) || l.href;
          out.push(new ExternalHyperlink({ link: l.href, children: [new TextRun({ text: label, style: 'Hyperlink', bold: style.bold, italics: style.italics })] }));
          break;
        }
        case 'text': {
          const tt = t as Tokens.Text;
          if (tt.tokens?.length) out.push(...this.inline(tt.tokens, style));
          else out.push(...this.textRuns(tt.text, style));
          break;
        }
        case 'escape': out.push(...this.textRuns((t as Tokens.Escape).text, style)); break;
        case 'html': out.push(...this.textRuns((t as Tokens.HTML).text.replace(/<[^>]+>/g, ''), style)); break;
        case 'image': out.push(...this.textRuns(`[Image: ${(t as Tokens.Image).text}]`, style)); break;
        default: if ('text' in t && typeof t.text === 'string') out.push(...this.textRuns(t.text, style));
      }
    }
    return out;
  }

  private plain(tokens: Token[]): string {
    return tokens.map((t) => ('tokens' in t && Array.isArray(t.tokens) ? this.plain(t.tokens) : 'text' in t ? String(t.text) : '')).join('')
      .replace(SENTINEL_RE, '');
  }

  blocks(tokens: Token[], ctx: { listLevel?: number } = {}): (Paragraph | Table)[] {
    const out: (Paragraph | Table)[] = [];
    for (const t of tokens) {
      switch (t.type) {
        case 'heading': {
          const h = t as Tokens.Heading;
          out.push(new Paragraph({ heading: HEADINGS[Math.min(h.depth, 6) - 1], children: this.inline(h.tokens) }));
          break;
        }
        case 'paragraph':
          out.push(new Paragraph({ children: this.inline((t as Tokens.Paragraph).tokens), spacing: { after: this.paraAfter } }));
          break;
        case 'text': {
          const tt = t as Tokens.Text;
          out.push(new Paragraph({ children: tt.tokens ? this.inline(tt.tokens) : this.textRuns(tt.text, {}) }));
          break;
        }
        case 'list': out.push(...this.list(t as Tokens.List, ctx.listLevel ?? 0)); break;
        case 'table': out.push(this.table(t as Tokens.Table)); break;
        case 'blockquote':
          for (const p of this.blocks((t as Tokens.Blockquote).tokens)) {
            out.push(p instanceof Paragraph ? p : p);
          }
          break;
        case 'code':
          for (const line of (t as Tokens.Code).text.split('\n')) {
            out.push(new Paragraph({ children: [new TextRun({ text: line, font: 'Consolas', size: 20 })], shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' } }));
          }
          break;
        case 'hr':
          out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'BBBBBB', space: 1 } }, children: [] }));
          break;
        case 'space': break;
        case 'html': {
          const txt = (t as Tokens.HTML).text.replace(/<[^>]+>/g, '').trim();
          if (txt) out.push(new Paragraph({ children: this.textRuns(txt, {}) }));
          break;
        }
        default:
          if ('text' in t && typeof t.text === 'string' && t.text.trim()) out.push(new Paragraph({ children: this.textRuns(t.text, {}) }));
      }
    }
    return out;
  }

  private list(list: Tokens.List, level: number): (Paragraph | Table)[] {
    const out: (Paragraph | Table)[] = [];
    const instance = list.ordered ? ++this.olInstance : 0;
    for (const item of list.items) {
      const first = item.tokens.find((x) => x.type === 'text' || x.type === 'paragraph') as Tokens.Text | Tokens.Paragraph | undefined;
      const prefix: ParagraphChild[] = item.task ? [new TextRun({ text: item.checked ? '☑ ' : '☐ ' })] : [];
      const children = [...prefix, ...(first ? this.inline(first.tokens ?? []) : [])];
      out.push(new Paragraph({
        children,
        ...(list.ordered ? { numbering: { reference: 'edura-ordered', level: Math.min(level, 8), instance } } : { bullet: { level: Math.min(level, 8) } }),
      }));
      for (const sub of item.tokens) {
        if (sub === first) continue;
        if (sub.type === 'list') out.push(...this.list(sub as Tokens.List, level + 1));
        else out.push(...this.blocks([sub], { listLevel: level + 1 }));
      }
    }
    return out;
  }

  private table(t: Tokens.Table): Table {
    const cell = (c: Tokens.TableCell, header: boolean) => new TableCell({
      children: [new Paragraph({ children: this.inline(c.tokens, header ? { bold: true } : {}) })],
      ...(header ? { shading: { type: ShadingType.CLEAR, fill: 'E5E7EB', color: 'auto' } } : {}),
    });
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({ tableHeader: true, children: t.header.map((h) => cell(h, true)) }),
        ...t.rows.map((r) => new TableRow({ children: r.map((c) => cell(c, false)) })),
      ],
    });
  }
}

const ALIGN = { left: AlignmentType.LEFT, justify: AlignmentType.JUSTIFIED, center: AlignmentType.CENTER, right: AlignmentType.RIGHT } as const;
const cmToTwip = (cm: number) => Math.round(cm * 566.93);
const PAGE_SIZES = { a4: { width: 11906, height: 16838 }, letter: { width: 12240, height: 15840 } } as const;

export interface MarkdownToDocxInput {
  title: string; markdown: string; citations: Citation[]; includeCitations: boolean;
  /**
   * Phase 8 — F: formatting (font, size, spacing, margins, alignment, page numbers) and a Word template. When both are
   * omitted, the saved export settings of the current request's user are used (see office-p8/prefs.ts); pass null for
   * the built-in look.
   */
  formatting?: DocxFormatting | null;
  template?: Buffer | null;
}

/**
 * Convert markdown (with [[c:n]] markers) to a .docx buffer.
 * includeCitations: markers become footnotes and a "Sources" list is appended; otherwise markers are removed.
 */
export async function markdownToDocx(a: MarkdownToDocxInput): Promise<Buffer> {
  let formatting = a.formatting ?? DEFAULT_DOCX_FORMATTING;
  let template = a.template ?? null;
  if (a.formatting === undefined && a.template === undefined) {
    const d = await exportDefaultsFor(currentExportContext());
    formatting = d.formatting; template = d.template;
  }
  const byIndex = new Map(a.citations.map((c) => [c.index, c]));
  const md = a.markdown
    .replace(/\[\[c:(\d+(?:\s*,\s*(?:c:)?\d+)*)\]\]/g, (_m, list: string) =>
      list.split(',').map((n) => `${OPEN}${n.replace(/c:/, '').trim()}${CLOSE}`).join(''));
  const b = new DocBuilder(byIndex, a.includeCitations, Math.round(formatting.paragraphSpacing * 20));
  const tokens = marked.lexer(md, { gfm: true });
  // Skip a leading H1 identical to the title (avoid a duplicated heading).
  const firstHeading = tokens.find((t) => t.type !== 'space');
  const body = firstHeading?.type === 'heading' && (firstHeading as Tokens.Heading).depth === 1
    && (firstHeading as Tokens.Heading).text.trim().toLowerCase() === a.title.trim().toLowerCase()
    ? tokens.filter((t) => t !== firstHeading) : tokens;

  const children: (Paragraph | Table)[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: a.title })] }),
    ...b.blocks(body),
  ];
  if (a.includeCitations && b.used.size) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: 'Sources' })] }));
    for (const idx of [...b.used].sort((x, y) => x - y)) {
      const c = byIndex.get(idx)!;
      const t = c.target;
      const runs: ParagraphChild[] = [new TextRun({ text: `[${idx}] `, bold: true })];
      if (t.kind === 'source') runs.push(new ExternalHyperlink({ link: t.url, children: [new TextRun({ text: t.title, style: 'Hyperlink' })] }));
      else runs.push(new TextRun({ text: `${t.fileName}${t.page ? `, p. ${t.page}` : ''}` }));
      if (c.verification !== 'unchecked') runs.push(new TextRun({ text: ` (${c.verification})`, italics: true, color: '6B7280' }));
      children.push(new Paragraph({ children: runs }));
    }
  }

  const headingRun = formatting.headingFont ? { font: formatting.headingFont } : {};
  const doc = new Document({
    title: a.title,
    creator: 'Edura Legal',
    styles: {
      default: {
        document: {
          run: { font: formatting.font, size: Math.round(formatting.fontSize * 2) },
          paragraph: { spacing: { line: Math.round(formatting.lineSpacing * 240), after: Math.round(formatting.paragraphSpacing * 20) }, alignment: ALIGN[formatting.alignment] },
        },
        title: { run: { ...headingRun } },
        heading1: { run: { ...headingRun } }, heading2: { run: { ...headingRun } }, heading3: { run: { ...headingRun } },
        heading4: { run: { ...headingRun } }, heading5: { run: { ...headingRun } }, heading6: { run: { ...headingRun } },
      },
    },
    numbering: {
      config: [{
        reference: 'edura-ordered',
        levels: Array.from({ length: 9 }, (_, level) => ({
          level,
          format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][level % 3]!,
          text: `%${level + 1}.`,
          alignment: AlignmentType.START,
          style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
        })),
      }],
    },
    footnotes: b.footnotes,
    sections: [{
      properties: {
        page: {
          size: PAGE_SIZES[formatting.pageSize],
          margin: { top: cmToTwip(formatting.margins.top), bottom: cmToTwip(formatting.margins.bottom), left: cmToTwip(formatting.margins.left), right: cmToTwip(formatting.margins.right) },
        },
      },
      ...(formatting.pageNumbers ? {
        footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES], size: 18 })] })] }) },
      } : {}),
      children,
    }],
  });
  const buffer = await Packer.toBuffer(doc);
  if (!template) return buffer;
  try {
    return await applyDocxTemplate(buffer, template);
  } catch (err) {
    console.warn('[ai] Word template could not be applied:', err instanceof Error ? err.message : err);
    return buffer;
  }
}

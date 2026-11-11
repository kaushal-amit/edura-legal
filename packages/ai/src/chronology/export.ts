/**
 * Chronology exports: CSV (pure) and a .docx with a real Word table (docx library).
 */
import {
  AlignmentType, BorderStyle, Document, HeadingLevel, Packer, PageOrientation, Paragraph, ShadingType, Table, TableCell,
  TableRow, TextRun, WidthType,
} from 'docx';

export interface ChronologyExportSource { fileName: string; page: number | null; quote: string }

export interface ChronologyExportRow {
  /** Human date ("12 March 2024", "Undated"). */
  date: string;
  /** Normalised ISO date or ''. */
  dateIso: string;
  /** Date as the source states it. */
  dateText: string;
  description: string;
  significance: string;
  status: string;
  entities: string[];
  issues: string[];
  sources: ChronologyExportSource[];
}

/** Quote a CSV field; neutralise spreadsheet formulas (a leading = + - @ tab or CR). */
export function csvField(v: string): string {
  let s = v ?? '';
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CHRONOLOGY_CSV_HEADER = ['Date', 'Date (ISO)', 'Date as stated', 'Fact', 'Significance', 'Status', 'People & entities', 'Issues', 'Source', 'Page', 'Quote'];

/** CSV with one row per fact (sources joined with " | "), UTF-8 BOM so Excel reads accents. */
export function buildChronologyCsv(rows: ChronologyExportRow[]): string {
  const lines = [CHRONOLOGY_CSV_HEADER.map(csvField).join(',')];
  for (const r of rows) {
    lines.push([
      r.date, r.dateIso, r.dateText, r.description, r.significance, r.status, r.entities.join('; '), r.issues.join('; '),
      r.sources.map((s) => s.fileName).join(' | '),
      r.sources.map((s) => (s.page ? String(s.page) : '')).join(' | '),
      r.sources.map((s) => s.quote.replace(/\s+/g, ' ').trim()).join(' | '),
    ].map(csvField).join(','));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}

const BORDER = { style: BorderStyle.SINGLE, size: 4, color: 'BFBFBF' };
const BORDERS = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER, insideHorizontal: BORDER, insideVertical: BORDER };

function cell(children: Paragraph[], width: number, header = false): TableCell {
  return new TableCell({
    children, width: { size: width, type: WidthType.PERCENTAGE },
    margins: { top: 60, bottom: 60, left: 90, right: 90 },
    ...(header ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'EDEDED' } } : {}),
  });
}

const p = (text: string, opts: { bold?: boolean; italics?: boolean; size?: number; color?: string } = {}) =>
  new Paragraph({ children: [new TextRun({ text, bold: opts.bold, italics: opts.italics, size: opts.size ?? 18, color: opts.color })] });

const WIDTHS = [12, 38, 9, 16, 25];

/** A landscape .docx: title, subtitle, then a table Date | Fact | Significance | Source | Quote. */
export async function buildChronologyDocx(a: { title: string; subtitle?: string; rows: ChronologyExportRow[] }): Promise<Buffer> {
  const header = new TableRow({
    tableHeader: true,
    children: ['Date', 'Fact', 'Significance', 'Source', 'Quote'].map((h, i) => cell([p(h, { bold: true })], WIDTHS[i]!, true)),
  });
  const body = a.rows.map((r) => new TableRow({
    cantSplit: false,
    children: [
      cell([p(r.date, { bold: true }), ...(r.dateText && r.dateText !== r.date ? [p(`"${r.dateText}"`, { italics: true, size: 16, color: '595959' })] : [])], WIDTHS[0]!),
      cell([
        p(r.description),
        ...(r.entities.length ? [p(`People & entities: ${r.entities.join('; ')}`, { size: 16, color: '595959' })] : []),
        ...(r.issues.length ? [p(`Issues: ${r.issues.join('; ')}`, { size: 16, color: '595959' })] : []),
        ...(r.status !== 'accepted' ? [p(r.status === 'proposed' ? 'Proposed (not yet reviewed)' : r.status, { italics: true, size: 16, color: '9C5700' })] : []),
      ], WIDTHS[1]!),
      cell([p(r.significance[0]?.toUpperCase() + r.significance.slice(1))], WIDTHS[2]!),
      cell(r.sources.length ? r.sources.map((s) => p(`${s.fileName}${s.page ? `, p. ${s.page}` : ''}`)) : [p('No source', { italics: true })], WIDTHS[3]!),
      cell(r.sources.length ? r.sources.map((s) => p(`"${s.quote.replace(/\s+/g, ' ').trim()}"`, { italics: true, size: 16 })) : [p('')], WIDTHS[4]!),
    ],
  }));
  const table = new Table({ rows: [header, ...body], width: { size: 100, type: WidthType.PERCENTAGE }, borders: BORDERS });
  const doc = new Document({
    creator: 'Edura Legal',
    title: a.title,
    styles: { default: { document: { run: { font: 'Calibri' } } } },
    sections: [{
      properties: { page: { size: { orientation: PageOrientation.LANDSCAPE }, margin: { top: 900, bottom: 900, left: 900, right: 900 } } },
      children: [
        new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: a.title })] }),
        ...(a.subtitle ? [new Paragraph({ alignment: AlignmentType.LEFT, children: [new TextRun({ text: a.subtitle, italics: true, color: '595959' })] })] : []),
        new Paragraph({ children: [] }),
        a.rows.length ? table : p('No facts to export.', { italics: true }),
      ],
    }],
  });
  return Packer.toBuffer(doc);
}

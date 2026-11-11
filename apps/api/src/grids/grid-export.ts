// Phase 7 — B: grid export table (optional source-snippet columns) and rendering, shared by the direct export
// (GET /grids/:id/export) and background exports (POST /grids/:id/exports).
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { and, asc, eq, files, getDb, gridCells, gridColumns, gridRowFiles, gridRows, isNull } from '@edura/db';
import type { Citation, GridDetailDTO } from '@edura/shared';

/** Neutralises spreadsheet formula injection in exported, model- or user-authored cell text. */
export function spreadsheetSafe(value: string): string {
  if (/^[+-]?[\d.,\s%$€£]+$/.test(value)) return value; // a plain (possibly negative) number
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** "file.pdf, p. 3: "quoted text"" per citation, newline separated, capped for spreadsheet cells. */
export function snippetText(citations: Citation[]): string {
  const lines = citations.map((c) => {
    const where = c.target.kind === 'file' ? `${c.target.fileName}${c.target.page != null ? `, p. ${c.target.page}` : ''}` : c.target.title;
    return `${where}: "${(c.quote ?? '').replace(/\s+/g, ' ').trim()}"`;
  });
  const text = lines.join('\n');
  return text.length > 2000 ? `${text.slice(0, 1997)}...` : text;
}

/** Header + one line per row. With `snippets`, each answer column is followed by a "<title> (sources)" column. */
export function exportTable(
  d: Pick<GridDetailDTO, 'columns' | 'rows' | 'cells'>, opts: { snippets?: boolean; groupNames?: Map<string, string[]> } = {},
): string[][] {
  const byKey = new Map(d.cells.map((c) => [`${c.rowId}:${c.columnId}`, c]));
  const header = ['Document'];
  for (const c of d.columns) {
    header.push(c.title);
    if (opts.snippets) header.push(`${c.title} (sources)`);
  }
  return [
    header,
    ...d.rows.map((r) => {
      const grouped = opts.groupNames?.get(r.id);
      const line = [spreadsheetSafe(grouped?.length ? `${r.fileName} (+ ${grouped.join('; ')})` : r.fileName)];
      for (const c of d.columns) {
        const cell = byKey.get(`${r.id}:${c.id}`);
        line.push(spreadsheetSafe(cell?.value ?? ''));
        if (opts.snippets) line.push(spreadsheetSafe(cell ? snippetText(cell.citations ?? []) : ''));
      }
      return line;
    }),
  ];
}

export function renderExport(table: string[][], format: 'csv' | 'xlsx'): { buffer: Buffer; contentType: string } {
  if (format === 'csv') {
    return { buffer: Buffer.from('﻿' + Papa.unparse(table), 'utf8'), contentType: 'text/csv; charset=utf-8' };
  }
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(table);
  ws['!cols'] = table[0]!.map((h, i) => ({ wch: i === 0 ? 40 : h.endsWith('(sources)') ? 60 : 30 }));
  XLSX.utils.book_append_sheet(wb, ws, 'Review');
  return { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

/** Loads what an export needs for a grid (rows of deleted files are left out, as in the grid view). */
export async function loadExportData(gridId: string): Promise<Pick<GridDetailDTO, 'columns' | 'rows' | 'cells'> & { groupNames: Map<string, string[]> }> {
  const db = getDb();
  const [columns, rows, cells, groups] = await Promise.all([
    db.select({ id: gridColumns.id, title: gridColumns.title }).from(gridColumns).where(eq(gridColumns.gridId, gridId)).orderBy(asc(gridColumns.ordinal)),
    db.select({ id: gridRows.id, ordinal: gridRows.ordinal, fileId: gridRows.fileId, fileName: files.name })
      .from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
      .where(and(eq(gridRows.gridId, gridId), isNull(files.deletedAt))).orderBy(asc(gridRows.ordinal)),
    db.select({ rowId: gridCells.rowId, columnId: gridCells.columnId, value: gridCells.value, citations: gridCells.citations })
      .from(gridCells).where(eq(gridCells.gridId, gridId)),
    db.select({ rowId: gridRowFiles.rowId, name: files.name }).from(gridRowFiles).innerJoin(files, eq(files.id, gridRowFiles.fileId))
      .where(eq(gridRowFiles.gridId, gridId)).orderBy(asc(gridRowFiles.ordinal)),
  ]);
  const groupNames = new Map<string, string[]>();
  for (const g of groups) groupNames.set(g.rowId, [...(groupNames.get(g.rowId) ?? []), g.name]);
  return {
    columns: columns as GridDetailDTO['columns'],
    rows,
    cells: cells as unknown as GridDetailDTO['cells'],
    groupNames,
  };
}

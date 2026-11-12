// Phase 7 — B: grid export table and rendering. The implementation lives in @edura/ai (exports-p7.ts) so the worker
// can build background exports too; these thin wrappers keep the API's synchronous export (GET /grids/:id/export)
// and the lazy-loading of @edura/ai unchanged.
import type { Citation, GridDetailDTO } from '@edura/shared';
import { ai } from '../common/lazy.js';

type ExportData = Pick<GridDetailDTO, 'columns' | 'rows' | 'cells'>;

export const spreadsheetSafe = (value: string): string => ai().spreadsheetSafe(value);
export const snippetText = (citations: Citation[]): string => ai().snippetText(citations);
export const exportTable = (d: ExportData, opts: { snippets?: boolean; groupNames?: Map<string, string[]> } = {}): string[][] => ai().exportTable(d, opts);
export const renderExport = (table: string[][], format: 'csv' | 'xlsx'): { buffer: Buffer; contentType: string } => ai().renderExport(table, format);
export const loadExportData = (gridId: string): Promise<ExportData & { groupNames: Map<string, string[]> }> => ai().loadExportData(gridId);

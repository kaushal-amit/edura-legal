// Phase 8 — G (G5): review tables as Assist context. `search_grid` reads the cells of the grids in scope (the API has
// already checked the caller can view each grid) and cites every answer through the source citations of its cell.
import { and, asc, eq, files, getDb, gridCells, gridColumns, gridRows, grids, ilike, inArray, isNull, or, sql } from '@edura/db';
import type { Citation, GridSearchHitDTO } from '@edura/shared';
import { formatCitable, type CitationRegistry } from '../citations.js';
import type { LoopTool } from './loop.js';

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'which', 'what', 'who', 'are', 'is', 'of', 'in', 'on', 'to', 'a', 'an',
  'or', 'by', 'any', 'all', 'does', 'do', 'have', 'has', 'from', 'table', 'grid', 'row', 'rows', 'column', 'columns', 'document', 'documents']);

/** Lower-case search terms of a query (stop words and 1-letter words dropped, at most 8). */
export function gridSearchTerms(query: string): string[] {
  const words = query.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}%$€£.-]+/u).map((w) => w.replace(/^[.-]+|[.-]+$/g, ''));
  return [...new Set(words.filter((w) => w.length >= 2 && !STOP.has(w)))].slice(0, 8);
}

/** Relevance of one cell to the terms: value matches weigh most, then column title, then document name. */
export function scoreGridCell(terms: string[], phrase: string, c: { value: string | null; columnTitle: string; fileName: string }): number {
  const value = (c.value ?? '').toLowerCase();
  const title = c.columnTitle.toLowerCase();
  const name = c.fileName.toLowerCase();
  let score = 0;
  for (const t of terms) {
    if (value.includes(t)) score += 3;
    if (title.includes(t)) score += 2;
    if (name.includes(t)) score += 2;
  }
  const p = phrase.trim().toLowerCase();
  if (p.length >= 4 && value.includes(p)) score += 4;
  return score;
}

export interface GridScopeInfo { id: string; name: string; rowCount: number; columns: { id: string; title: string; type: string }[] }

/** The grids in scope (workspace-checked), with their columns, for the system prompt and the tool. */
export async function loadGridScope(workspaceId: string, gridIds: string[]): Promise<GridScopeInfo[]> {
  if (!gridIds.length) return [];
  const db = getDb();
  const gs = await db.select({ id: grids.id, name: grids.name }).from(grids)
    .where(and(eq(grids.workspaceId, workspaceId), inArray(grids.id, gridIds)));
  if (!gs.length) return [];
  const ids = gs.map((g) => g.id);
  const [cols, counts] = await Promise.all([
    db.select({ id: gridColumns.id, gridId: gridColumns.gridId, title: gridColumns.title, type: gridColumns.type }).from(gridColumns)
      .where(inArray(gridColumns.gridId, ids)).orderBy(asc(gridColumns.ordinal)),
    db.select({ gridId: gridRows.gridId, n: sql<number>`count(*)::int` }).from(gridRows).where(inArray(gridRows.gridId, ids)).groupBy(gridRows.gridId),
  ]);
  const n = new Map(counts.map((c) => [c.gridId, Number(c.n)]));
  return gridIds.flatMap((id) => {
    const g = gs.find((x) => x.id === id);
    if (!g) return [];
    return [{ id: g.id, name: g.name, rowCount: n.get(g.id) ?? 0, columns: cols.filter((c) => c.gridId === g.id).map((c) => ({ id: c.id, title: c.title, type: c.type })) }];
  });
}

/** System-prompt lines describing the review tables in scope. */
export function gridScopeBlock(scope: GridScopeInfo[]): string {
  if (!scope.length) return '';
  return [
    'Review tables in scope (use search_grid; cite answers with the markers it returns):',
    ...scope.map((g) => `- "${g.name}" (gridId: ${g.id}) — ${g.rowCount} documents; columns: ${g.columns.map((c) => c.title).join(', ') || '(none yet)'}`),
  ].join('\n');
}

const CANDIDATE_LIMIT = 3000;

/** Ranked matching cells of the grids (answered or edited cells only, deleted files excluded). */
export async function searchGridCells(a: {
  workspaceId: string; gridIds: string[]; query: string; columns?: string[]; limit?: number;
}): Promise<GridSearchHitDTO[]> {
  if (!a.gridIds.length) return [];
  const terms = gridSearchTerms(a.query);
  const db = getDb();
  const colFilter = (a.columns ?? []).map((c) => c.trim().toLowerCase()).filter(Boolean);
  const like = (t: string) => `%${t.replace(/[\\%_]/g, '\\$&')}%`;
  const termConds = terms.flatMap((t) => [ilike(gridCells.value, like(t)), ilike(gridColumns.title, like(t)), ilike(files.name, like(t))]);
  const rows = await db.select({
    gridId: grids.id, gridName: grids.name, rowId: gridRows.id, ordinal: gridRows.ordinal, fileName: files.name,
    columnId: gridColumns.id, columnTitle: gridColumns.title, columnOrdinal: gridColumns.ordinal, value: gridCells.value, citations: gridCells.citations,
  }).from(gridCells)
    .innerJoin(grids, eq(grids.id, gridCells.gridId))
    .innerJoin(gridColumns, eq(gridColumns.id, gridCells.columnId))
    .innerJoin(gridRows, eq(gridRows.id, gridCells.rowId))
    .innerJoin(files, eq(files.id, gridRows.fileId))
    .where(and(
      eq(grids.workspaceId, a.workspaceId), inArray(grids.id, a.gridIds), isNull(files.deletedAt),
      inArray(gridCells.status, ['done', 'edited']),
      termConds.length ? or(...termConds) : undefined,
    ))
    .orderBy(asc(gridRows.ordinal), asc(gridColumns.ordinal))
    .limit(CANDIDATE_LIMIT);
  const limit = Math.min(Math.max(a.limit ?? 30, 1), 80);
  const hits: GridSearchHitDTO[] = [];
  for (const r of rows) {
    if (colFilter.length && !colFilter.some((c) => r.columnTitle.toLowerCase().includes(c))) continue;
    const score = terms.length ? scoreGridCell(terms, a.query, r) : 1;
    if (terms.length && score === 0) continue;
    hits.push({
      gridId: r.gridId, gridName: r.gridName, rowId: r.rowId, fileName: r.fileName, columnId: r.columnId, columnTitle: r.columnTitle,
      value: r.value, score, citations: (r.citations ?? []) as Citation[],
    });
  }
  // Stable: best score first, then table order (rows came sorted by ordinal).
  return hits.map((h, i) => ({ h, i })).sort((x, y) => y.h.score - x.h.score || x.i - y.i).slice(0, limit).map((x) => x.h);
}

/** Tool output: hits grouped by document, each answer followed by the citation markers of its sources. */
export function formatGridHits(hits: GridSearchHitDTO[], registry: CitationRegistry): { content: string; cited: number } {
  const byRow = new Map<string, GridSearchHitDTO[]>();
  for (const h of hits) byRow.set(`${h.gridId}:${h.rowId}`, [...(byRow.get(`${h.gridId}:${h.rowId}`) ?? []), h]);
  const blocks: string[] = [];
  const items = new Map<number, ReturnType<CitationRegistry['addTarget']>>();
  for (const group of byRow.values()) {
    const first = group[0]!;
    const lines = group.map((h) => {
      const markers = h.citations.map((c) => {
        const it = registry.addTarget(c.target, c.quote);
        items.set(it.index, it);
        return `[[c:${it.index}]]`;
      }).join('');
      return `  - ${h.columnTitle}: ${h.value ?? '(blank)'}${markers ? ` ${markers}` : ' (no source citation on this cell)'}`;
    });
    blocks.push(`- Table "${first.gridName}" · document: ${first.fileName}\n${lines.join('\n')}`);
  }
  const passages = [...items.values()].map((i) => formatCitable(i, 600)).join('\n\n');
  return {
    content: `${blocks.join('\n')}${passages ? `\n\nPassages behind these cells (cite with the markers above):\n\n${passages}` : ''}`,
    cited: items.size,
  };
}

/** Overview of each grid (columns and the first rows) when the model asks without a query. */
async function gridOverview(workspaceId: string, gridIds: string[], registry: CitationRegistry, rowsPerGrid = 15) {
  const db = getDb();
  const hits: GridSearchHitDTO[] = [];
  for (const gid of gridIds) {
    const rows = await db.select({ id: gridRows.id }).from(gridRows).innerJoin(files, eq(files.id, gridRows.fileId))
      .where(and(eq(gridRows.gridId, gid), isNull(files.deletedAt))).orderBy(asc(gridRows.ordinal)).limit(rowsPerGrid);
    if (!rows.length) continue;
    const cells = await db.select({
      gridName: grids.name, rowId: gridRows.id, ordinal: gridRows.ordinal, fileName: files.name, columnId: gridColumns.id, columnTitle: gridColumns.title,
      colOrd: gridColumns.ordinal, value: gridCells.value, citations: gridCells.citations,
    }).from(gridCells)
      .innerJoin(grids, eq(grids.id, gridCells.gridId)).innerJoin(gridColumns, eq(gridColumns.id, gridCells.columnId))
      .innerJoin(gridRows, eq(gridRows.id, gridCells.rowId)).innerJoin(files, eq(files.id, gridRows.fileId))
      .where(and(eq(grids.workspaceId, workspaceId), eq(gridCells.gridId, gid), inArray(gridCells.rowId, rows.map((r) => r.id)), inArray(gridCells.status, ['done', 'edited'])))
      .orderBy(asc(gridRows.ordinal), asc(gridColumns.ordinal));
    for (const c of cells) hits.push({ gridId: gid, gridName: c.gridName, rowId: c.rowId, fileName: c.fileName, columnId: c.columnId, columnTitle: c.columnTitle, value: c.value, score: 1, citations: (c.citations ?? []) as Citation[] });
  }
  return formatGridHits(hits, registry);
}

export function makeGridAssistTools(a: { workspaceId: string; grids: GridScopeInfo[]; registry: CitationRegistry }): LoopTool[] {
  if (!a.grids.length) return [];
  const ids = a.grids.map((g) => g.id);
  return [{
    def: {
      name: 'search_grid',
      description: 'Search the answers in the review tables in scope (each row is a document, each column a question). Returns matching cells grouped by document, each followed by citation markers for the passages behind the answer; cite those markers. Leave `query` empty for an overview of the first rows. Use `columns` to restrict to some column titles.',
      input_schema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words to look for in answers, column titles or document names.' },
          gridId: { type: 'string', enum: ids, description: 'Optional: one table only.' },
          columns: { type: 'array', items: { type: 'string' }, description: 'Optional: column titles (or parts of them).' },
          limit: { type: 'number', description: 'Default 30, max 80.' },
        },
      },
    },
    label: (i) => (String(i.query ?? '').trim() ? `Searching review tables for "${String(i.query).slice(0, 80)}"` : 'Reading the review tables'),
    async run(input) {
      const query = String(input.query ?? '').trim();
      const gridId = typeof input.gridId === 'string' ? input.gridId : null;
      if (gridId && !ids.includes(gridId)) return { content: 'That table is not in scope for this conversation.', summary: 'Table not in scope', isError: true };
      const scope = gridId ? [gridId] : ids;
      if (!query) {
        const o = await gridOverview(a.workspaceId, scope, a.registry);
        return { content: o.content || 'The tables have no answered cells yet.', summary: `Overview of ${scope.length} table${scope.length === 1 ? '' : 's'}`, count: o.cited };
      }
      const columns = Array.isArray(input.columns) ? input.columns.map(String).slice(0, 20) : undefined;
      const hits = await searchGridCells({ workspaceId: a.workspaceId, gridIds: scope, query, columns, limit: Number(input.limit) || undefined });
      if (!hits.length) return { content: 'No matching answers in the review tables.', summary: 'No matching cells', count: 0 };
      const out = formatGridHits(hits, a.registry);
      const docs = new Set(hits.map((h) => `${h.gridId}:${h.rowId}`)).size;
      return { content: out.content, summary: `${hits.length} cell${hits.length === 1 ? '' : 's'} from ${docs} document${docs === 1 ? '' : 's'}`, count: hits.length };
    },
  }];
}

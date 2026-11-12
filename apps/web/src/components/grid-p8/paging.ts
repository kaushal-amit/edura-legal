'use client';
// Phase 8 — G (G21): large review grids load page by page. Small grids come back whole from GET /grids/:id?paged=1
// (no `paged` field) and behave exactly as before. For large grids the first page arrives with `paged.nextCursor`;
// loadMore() appends the next page to the cached grid, and a refetch reloads as many pages as were already loaded.
import { useCallback, useRef, useState } from 'react';
import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import type { GridColumnLanguagesDTO, GridDetailDTO, GridRowsPageDTO } from '@edura/shared';
import { api } from '@/lib/api';

export function mergeGridPage(g: GridDetailDTO, page: GridRowsPageDTO): GridDetailDTO {
  const haveRows = new Set(g.rows.map((r) => r.id));
  const haveCells = new Set(g.cells.map((c) => c.id));
  return {
    ...g,
    rows: [...g.rows, ...page.rows.filter((r) => !haveRows.has(r.id))],
    cells: [...g.cells, ...page.cells.filter((c) => !haveCells.has(c.id))],
    rowCount: page.totalRows,
    paged: g.paged ? { ...g.paged, nextCursor: page.nextCursor, totalRows: page.totalRows } : g.paged,
  };
}

const pageUrl = (gridId: string, cursor: string, limit: number) => `/grids/${gridId}/rows?cursor=${encodeURIComponent(cursor)}&limit=${limit}`;

/** queryFn for the grid page: whole grid when small; first page (plus already-loaded pages on refetch) when large. */
export async function fetchGridDetail(gridId: string, previous: GridDetailDTO | undefined): Promise<GridDetailDTO> {
  let g = await api.get<GridDetailDTO>(`/grids/${gridId}?paged=1`);
  if (!g.paged) return g;
  const want = previous?.paged ? previous.rows.length : 0;
  while (g.paged?.nextCursor && g.rows.length < want) {
    g = mergeGridPage(g, await api.get<GridRowsPageDTO>(pageUrl(gridId, g.paged.nextCursor, g.paged.pageSize)));
  }
  return g;
}

export function useGridPaging(gridId: string, key: QueryKey) {
  const qc = useQueryClient();
  const busy = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadMore = useCallback(async () => {
    const g = qc.getQueryData<GridDetailDTO>(key);
    const cursor = g?.paged?.nextCursor;
    if (!g?.paged || !cursor || busy.current) return;
    busy.current = true;
    setLoadingMore(true);
    try {
      const page = await api.get<GridRowsPageDTO>(pageUrl(gridId, cursor, g.paged.pageSize));
      qc.setQueryData<GridDetailDTO>(key, (cur) => (cur ? mergeGridPage(cur, page) : cur));
    } finally {
      busy.current = false;
      setLoadingMore(false);
    }
  }, [qc, key, gridId]);
  return { loadMore, loadingMore };
}

/** Per-column answer languages (here rather than in GridP8Dialogs so the grid page need not load the dialogs). */
export function useColumnLanguages(gridId: string, enabled = true) {
  return useQuery({
    queryKey: ['grid-column-languages', gridId],
    queryFn: () => api.get<GridColumnLanguagesDTO>(`/grids/${gridId}/columns/languages`),
    enabled,
    staleTime: 30_000,
  });
}

'use client';
// Phase 7 — B: client state for the review grid upgrades (overlay on top of GridDetailDTO).
import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { GridCellFlag, GridCellMarkDTO, GridOverlayDTO, GridRowMetaDTO } from '@edura/shared';
import { api } from '@/lib/api';

export const overlayKey = (gridId: string) => ['grid-p7', gridId] as const;

export function useGridOverlay(gridId: string) {
  const qc = useQueryClient();
  const key = useMemo(() => overlayKey(gridId), [gridId]);
  const q = useQuery({ queryKey: key, queryFn: () => api.get<GridOverlayDTO>(`/grids/${gridId}/p7`) });
  const set = useCallback((o: GridOverlayDTO) => qc.setQueryData(key, o), [qc, key]);
  const patchMarks = useCallback((marks: GridCellMarkDTO[]) => qc.setQueryData<GridOverlayDTO>(key, (o) => {
    if (!o) return o;
    const byId = new Map(o.marks.map((m) => [m.cellId, m]));
    for (const m of marks) byId.set(m.cellId, m);
    return { ...o, marks: [...byId.values()] };
  }), [qc, key]);
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: key }), [qc, key]);
  const marks = useMemo(() => new Map((q.data?.marks ?? []).map((m) => [m.cellId, m])), [q.data?.marks]);
  const rows = useMemo(() => new Map((q.data?.rows ?? []).map((r) => [r.rowId, r])), [q.data?.rows]);
  return { overlay: q.data, query: q, set, patchMarks, refresh, marks, rows };
}

export type MarkMap = Map<string, GridCellMarkDTO>;
export type RowMetaMap = Map<string, GridRowMetaDTO>;

/** Flag swatches (design-system status tokens; purple is a blend of the info and negative tokens). */
export const FLAG_STYLES: Record<GridCellFlag, { bar: string; dot: string }> = {
  red: { bar: 'bg-negative', dot: 'bg-negative' },
  amber: { bar: 'bg-caution', dot: 'bg-caution' },
  green: { bar: 'bg-positive', dot: 'bg-positive' },
  blue: { bar: 'bg-info', dot: 'bg-info' },
  purple: { bar: 'bg-[color-mix(in_oklab,var(--info),var(--negative))]', dot: 'bg-[color-mix(in_oklab,var(--info),var(--negative))]' },
};

/** Row filters (B8). */
export interface RowFilter { assignee: string; flag: GridCellFlag | ''; verified: '' | 'verified' | 'unverified'; starred: boolean }
export const EMPTY_FILTER: RowFilter = { assignee: '', flag: '', verified: '', starred: false };
export const filterActive = (f: RowFilter) => !!(f.assignee || f.flag || f.verified || f.starred);

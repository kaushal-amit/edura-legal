'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, Download, MessagesSquare, Plus, RefreshCw, RotateCw, Table2, Workflow } from 'lucide-react';
import { toast } from 'sonner';
import type { Citation, GridCellDTO, GridColumnDTO, GridDetailDTO, ProjectDTO } from '@edura/shared';
import { SourceOverlay } from '@/components/grid/SourceOverlay';
import { Button, EmptyState, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { AskGridPanel } from '@/components/grid/AskGridPanel';
import { CellPanel } from '@/components/grid/CellPanel';
import { ColumnDialog } from '@/components/grid/ColumnDialog';
import { PublishWorkflowDialog } from '@/components/grid/PublishWorkflowDialog';
import { ReviewGrid } from '@/components/grid/ReviewGrid';
import { GridShimmerStyle, cellKey } from '@/components/grid/cells';
import { FileDrawer } from '@/components/vault/FileDrawer';
import { Menu, MenuItem, Skeleton, errMsg } from '@/components/vault/shared';
import { useEventStream } from '@/components/vault/useEventStream';

type CellEvent = { rowId: string; columnId: string } & Partial<Pick<GridCellDTO, 'status' | 'value' | 'verdict' | 'citations'>>;

export default function GridPage() {
  const { projectId, gridId } = useParams<{ projectId: string; gridId: string }>();
  const qc = useQueryClient();
  const key = useMemo(() => ['grid', gridId] as const, [gridId]);

  const gridQ = useQuery({
    queryKey: key,
    queryFn: () => api.get<GridDetailDTO>('/grids/' + gridId),
    // Safety net behind the live stream while work is in flight.
    refetchInterval: (q) => (q.state.data?.cells.some((c) => c.status === 'pending' || c.status === 'running') ? 12_000 : false),
  });
  const project = useQuery({ queryKey: ['project', projectId], queryFn: () => api.get<ProjectDTO>('/projects/' + projectId) });
  const grid = gridQ.data;
  const canEdit = !!project.data && project.data.permission !== 'view';

  const [selectedCellId, setSelectedCellId] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [columnDialog, setColumnDialog] = useState<{ open: boolean; column: GridColumnDTO | null }>({ open: false, column: null });
  const [publishOpen, setPublishOpen] = useState(false);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [cite, setCite] = useState<{ citation: Citation; all: Citation[] } | null>(null);

  const closeCite = useCallback(() => setCite(null), []);
  const setGrid = useCallback((g: GridDetailDTO) => qc.setQueryData(key, g), [qc, key]);
  const patchCell = useCallback(
    (patch: Partial<GridCellDTO> & { id: string }) =>
      qc.setQueryData<GridDetailDTO>(key, (g) => (g ? { ...g, cells: g.cells.map((c) => (c.id === patch.id ? { ...c, ...patch } : c)) } : g)),
    [qc, key],
  );

  // ── Live cell updates: buffer SSE events and apply them in batches ──
  const buffer = useRef<CellEvent[]>([]);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(() => {
    flushTimer.current = null;
    const events = buffer.current;
    buffer.current = [];
    if (!events.length) return;
    const latest = new Map<string, CellEvent>();
    for (const e of events) latest.set(cellKey(e.rowId, e.columnId), { ...latest.get(cellKey(e.rowId, e.columnId)), ...e });
    let unknown = false;
    let settled = false;
    qc.setQueryData<GridDetailDTO>(key, (g) => {
      if (!g) return g;
      const seen = new Set<string>();
      const cells = g.cells.map((c) => {
        const k = cellKey(c.rowId, c.columnId);
        const e = latest.get(k);
        if (!e) return c;
        seen.add(k);
        const next: GridCellDTO = { ...c, status: e.status ?? c.status };
        if (e.value !== undefined) next.value = e.value;
        if (e.verdict !== undefined) next.verdict = e.verdict;
        if (e.citations !== undefined) next.citations = e.citations;
        if (e.status === 'running' || e.status === 'pending') next.error = null;
        if (e.status === 'done' || e.status === 'error') settled = true;
        return next;
      });
      unknown = seen.size < latest.size;
      return { ...g, cells };
    });
    // Rationale and error text are not part of the event; pick them up with a debounced refetch.
    if (unknown || settled) {
      if (refetchTimer.current) clearTimeout(refetchTimer.current);
      refetchTimer.current = setTimeout(() => qc.invalidateQueries({ queryKey: key }), unknown ? 300 : 1500);
    }
  }, [qc, key]);

  useEventStream(`/grids/${gridId}/stream`, (ev) => {
    if (ev.type !== 'grid.cell') return;
    buffer.current.push(ev as unknown as CellEvent);
    if (!flushTimer.current) flushTimer.current = setTimeout(flush, 150);
  });
  useEffect(() => () => {
    if (flushTimer.current) clearTimeout(flushTimer.current);
    if (refetchTimer.current) clearTimeout(refetchTimer.current);
  }, []);

  // ── Derived ──
  const cellMap = useMemo(() => {
    const m = new Map<string, GridCellDTO>();
    for (const c of grid?.cells ?? []) m.set(cellKey(c.rowId, c.columnId), c);
    return m;
  }, [grid?.cells]);
  const stats = useMemo(() => {
    const cells = grid?.cells ?? [];
    let done = 0, active = 0, failed = 0;
    for (const c of cells) {
      if (c.status === 'done' || c.status === 'edited') done++;
      else if (c.status === 'error') failed++;
      else active++;
    }
    return { total: cells.length, done, active, failed };
  }, [grid?.cells]);
  const selectedCell = useMemo(() => grid?.cells.find((c) => c.id === selectedCellId) ?? null, [grid?.cells, selectedCellId]);

  // ── Mutations ──
  const sync = useMutation({
    mutationFn: () => api.post<GridDetailDTO>(`/grids/${gridId}/sync`),
    onSuccess: (g) => {
      const added = g.rows.length - (grid?.rows.length ?? 0);
      setGrid(g);
      toast.success(added > 0 ? `${added} document${added === 1 ? '' : 's'} added to the grid` : 'The grid is up to date');
    },
    onError: (e) => toast.error(errMsg(e, 'Could not sync files')),
  });
  const run = useMutation({
    mutationFn: (cellIds: string[]) => api.post<void>(`/grids/${gridId}/run`, { cellIds }),
    onSuccess: (_d, cellIds) => {
      const ids = new Set(cellIds);
      qc.setQueryData<GridDetailDTO>(key, (g) => (g ? { ...g, cells: g.cells.map((c) => (ids.has(c.id) ? { ...c, status: 'pending', error: null } : c)) } : g));
    },
    onError: (e) => toast.error(errMsg(e, 'Could not start the run')),
  });
  const deleteColumn = useMutation({
    mutationFn: (colId: string) => api.del<GridDetailDTO>(`/grids/${gridId}/columns/${colId}`),
    onSuccess: (g) => { if (g) setGrid(g); else qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast.error(errMsg(e, 'Could not delete the column')),
  });

  if (gridQ.isError) {
    return (
      <div className="px-8 py-10">
        <EmptyState
          title="Review grid unavailable"
          description={errMsg(gridQ.error, 'This grid could not be loaded.')}
          action={<Link href={`/vault/${projectId}?tab=grids`}><Button variant="secondary">Back to project</Button></Link>}
        />
      </div>
    );
  }

  const pct = stats.total ? Math.round(((stats.done + stats.failed) / stats.total) * 100) : 0;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <GridShimmerStyle />
      {/* Toolbar */}
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-3">
        <div className="min-w-0 flex-1">
          <Link href={`/vault/${projectId}?tab=grids`} className="inline-flex items-center gap-1 rounded text-xs text-fg-muted hover:text-fg">
            <ChevronLeft className="h-3.5 w-3.5" />{project.data?.name ?? 'Project'}
          </Link>
          {grid ? (
            <div className="flex items-center gap-3">
              <h1 className="truncate font-display text-[22px]">{grid.name}</h1>
              <span className="shrink-0 text-xs text-fg-subtle">{grid.rows.length} documents · {grid.columns.length} columns</span>
              {stats.total > 0 && (
                <span className="flex shrink-0 items-center gap-2 text-xs text-fg-muted" aria-live="polite">
                  {stats.active > 0 ? (
                    <>
                      <Spinner className="h-3.5 w-3.5 text-accent" />
                      <span className="h-1 w-24 overflow-hidden rounded-full bg-surface-3"><span className="block h-full bg-accent transition-all" style={{ width: pct + '%' }} /></span>
                      {stats.done + stats.failed}/{stats.total} cells
                    </>
                  ) : (
                    <span className="text-fg-subtle">All cells complete</span>
                  )}
                  {stats.failed > 0 && <span className="text-negative">{stats.failed} failed</span>}
                </span>
              )}
            </div>
          ) : (
            <Skeleton className="mt-1 h-7 w-64" />
          )}
        </div>

        {grid && (
          <div className="flex shrink-0 items-center gap-2">
            {canEdit && stats.failed > 0 && (
              <Button variant="secondary" size="sm" loading={run.isPending} onClick={() => run.mutate(grid.cells.filter((c) => c.status === 'error').map((c) => c.id))}>
                {!run.isPending && <RotateCw className="h-3.5 w-3.5" />}Retry failed
              </Button>
            )}
            {canEdit && (
              <Button variant="secondary" size="sm" loading={sync.isPending} onClick={() => sync.mutate()} title="Add project files that are not yet in this grid">
                {!sync.isPending && <RefreshCw className="h-3.5 w-3.5" />}Sync
                {grid.newFileCount > 0 && <span className="rounded-full bg-accent px-1.5 text-[10px] font-semibold leading-4 text-accent-fg">{grid.newFileCount}</span>}
              </Button>
            )}
            <Menu trigger={<Button variant="secondary" size="sm"><Download className="h-3.5 w-3.5" />Export</Button>}>
              <MenuItem onSelect={() => { window.location.href = api.url(`/grids/${gridId}/export?format=csv`); }}>CSV (.csv)</MenuItem>
              <MenuItem onSelect={() => { window.location.href = api.url(`/grids/${gridId}/export?format=xlsx`); }}>Excel (.xlsx)</MenuItem>
            </Menu>
            {canEdit && (
              <Button variant="secondary" size="sm" onClick={() => setPublishOpen(true)} disabled={!grid.columns.length}>
                <Workflow className="h-3.5 w-3.5" />Publish as workflow
              </Button>
            )}
            <Button variant={askOpen ? 'primary' : 'outline'} size="sm" onClick={() => { setAskOpen((o) => !o); setSelectedCellId(null); }} aria-pressed={askOpen}>
              <MessagesSquare className="h-3.5 w-3.5" />Ask the grid
            </Button>
          </div>
        )}
      </header>

      {/* Body */}
      <div className="flex min-h-0 flex-1">
        {!grid ? (
          <div className="flex-1 space-y-2 border-t border-border px-6 py-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
        ) : grid.rows.length === 0 ? (
          <div className="flex-1 border-t border-border">
            <EmptyState
              icon={<Table2 className="h-8 w-8" />}
              title="No documents in this grid"
              description="Add processed files to the project, then sync to bring them in as rows."
              action={canEdit && <Button loading={sync.isPending} onClick={() => sync.mutate()}><RefreshCw className="h-4 w-4" />Sync files</Button>}
            />
          </div>
        ) : grid.columns.length === 0 ? (
          <div className="flex-1 border-t border-border">
            <EmptyState
              icon={<Table2 className="h-8 w-8" />}
              title="Add your first column"
              description="Each column asks one question of every document."
              action={canEdit && <Button onClick={() => setColumnDialog({ open: true, column: null })}><Plus className="h-4 w-4" />Add column</Button>}
            />
          </div>
        ) : (
          <ReviewGrid
            grid={grid}
            cellMap={cellMap}
            selectedCellId={selectedCellId}
            canEdit={canEdit}
            onCellClick={(c) => { setSelectedCellId(c.id); setAskOpen(false); }}
            onOpenFile={setOpenFile}
            onAddColumn={() => setColumnDialog({ open: true, column: null })}
            onEditColumn={(column) => setColumnDialog({ open: true, column })}
            onRerunColumn={(col) => run.mutate(grid.cells.filter((c) => c.columnId === col.id).map((c) => c.id))}
            onDeleteColumn={(col) => { if (window.confirm(`Delete the column "${col.title}" and its answers?`)) deleteColumn.mutate(col.id); }}
          />
        )}

        {grid && selectedCell && !askOpen && (
          <CellPanel
            gridId={gridId}
            cell={selectedCell}
            column={grid.columns.find((c) => c.id === selectedCell.columnId)}
            row={grid.rows.find((r) => r.id === selectedCell.rowId)}
            canEdit={canEdit}
            onClose={() => setSelectedCellId(null)}
            onCite={(citation, all) => setCite({ citation, all })}
            onCellChange={patchCell}
          />
        )}
        {grid && askOpen && <AskGridPanel gridId={gridId} onClose={() => setAskOpen(false)} onCite={(citation, all) => setCite({ citation, all })} />}
      </div>

      {grid && (
        <>
          <ColumnDialog
            grid={grid}
            column={columnDialog.column}
            open={columnDialog.open}
            onOpenChange={(open) => setColumnDialog((s) => ({ ...s, open }))}
            onSaved={setGrid}
          />
          <PublishWorkflowDialog grid={grid} open={publishOpen} onOpenChange={setPublishOpen} />
        </>
      )}
      <FileDrawer fileId={openFile} onClose={() => setOpenFile(null)} />
      <SourceOverlay cite={cite} onClose={closeCite} />
    </div>
  );
}

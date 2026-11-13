'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, MessagesSquare, Plus, RefreshCw, RotateCw, ScrollText, Sparkles, Star, Table2, Users, Workflow } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { Citation, GridCellDTO, GridColumnDTO, GridDetailDTO, ProjectDTO } from '@edura/shared';
import dynamic from 'next/dynamic';
import { ActionBar, Badge, Breadcrumbs, Button, EmptyState, ErrorState, SkeletonRows, Spinner, StatusDot, buttonVariants, type ActionItem } from '@/components/ui';
import { api } from '@/lib/api';
import { ReviewGrid } from '@/components/grid/ReviewGrid';
import { GridShimmerStyle, cellKey } from '@/components/grid/cells';
import { Select, Skeleton, errMsg } from '@/components/vault/shared';
import { useEventStream } from '@/components/vault/useEventStream';
import { useMe } from '@/lib/hooks';
import { cn } from '@/lib/utils';
// Phase 7 — B
import { BulkBar, RowFilterBar } from '@/components/grid-p7/BulkBar';
import { GridRiskBar, RiskRuleDialog, useGridDensity, useGridRisk } from '@/components/grid/GridRisk'; // Phase 14 — P3
import { EMPTY_FILTER, useGridOverlay, type RowFilter } from '@/components/grid-p7/overlay';
import type { GridRowDTO } from '@edura/shared';
// Phase 8 — G
import { FolderTree } from 'lucide-react';
import { fetchGridDetail, useColumnLanguages, useGridPaging } from '@/components/grid-p8/paging';
import { confirmAsync } from '@/components/common/confirm';

// Phase 10: panels, dialogs and drawers open on a click, so their code loads on demand and they mount only while open.
const SidePanelSkeleton = () => (
  <aside className="flex shrink-0 flex-col border-l border-t border-border bg-surface max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-[min(440px,100vw)] lg:w-[400px]" aria-busy="true">
    <div className="flex h-12 items-center border-b border-border px-4"><Skeleton className="h-4 w-36" /></div>
    <div className='space-y-3 p-4'>{['w-11/12', 'w-full', 'w-3/4', 'w-5/6'].map((w) => <Skeleton key={w} className={`h-3.5 ${w}`} />)}</div>
  </aside>
);
const CellPanel = dynamic(() => import('@/components/grid/CellPanel').then((m) => m.CellPanel), { loading: SidePanelSkeleton });
const GridNextSteps = dynamic(() => import('@/components/next-steps/NextSteps').then((m) => m.GridNextSteps)); // Phase 14 — F1
const AskGridPanel = dynamic(() => import('@/components/grid/AskGridPanel').then((m) => m.AskGridPanel), { loading: SidePanelSkeleton });
const TableActionsPanel = dynamic(() => import('@/components/grid-p7/TableActionsPanel').then((m) => m.TableActionsPanel), { loading: SidePanelSkeleton });
const ColumnDialog = dynamic(() => import('@/components/grid/ColumnDialog').then((m) => m.ColumnDialog));
const PublishWorkflowDialog = dynamic(() => import('@/components/grid/PublishWorkflowDialog').then((m) => m.PublishWorkflowDialog));
const InstructionsDialog = dynamic(() => import('@/components/grid-p7/GridDialogs').then((m) => m.InstructionsDialog));
const ExportDialog = dynamic(() => import('@/components/grid-p7/GridDialogs').then((m) => m.ExportDialog));
const GroupFilesDialog = dynamic(() => import('@/components/grid-p7/GridDialogs').then((m) => m.GroupFilesDialog));
const ExportReadyBanner = dynamic(() => import('@/components/grid-p7/GridDialogs').then((m) => m.ExportReadyBanner));
const ColumnLanguageDialog = dynamic(() => import('@/components/grid-p8/GridP8Dialogs').then((m) => m.ColumnLanguageDialog));
const GroupFolderDialog = dynamic(() => import('@/components/grid-p8/GridP8Dialogs').then((m) => m.GroupFolderDialog));
const RowPreviewer = dynamic(() => import('@/components/grid-p8/RowPreviewer').then((m) => m.RowPreviewer));
const ShareDialogP8 = dynamic(() => import('@/components/sharing-p8/SharePanel').then((m) => m.ShareDialogP8)); // Phase 8 — P
const FileDrawer = dynamic(() => import('@/components/vault/FileDrawer').then((m) => m.FileDrawer));
const SourceOverlay = dynamic(() => import('@/components/grid/SourceOverlay').then((m) => m.SourceOverlay));

type CellEvent = { rowId: string; columnId: string } & Partial<Pick<GridCellDTO, 'status' | 'value' | 'verdict' | 'citations'>>;

export default function GridPage() {
  // Phase 8 — G: also served at /grids/[gridId] for standalone tables (no projectId in the route).
  const params = useParams<{ projectId?: string; gridId: string }>();
  const gridId = params.gridId;
  const qc = useQueryClient();
  const key = useMemo(() => ['grid', gridId] as const, [gridId]);

  const gridQ = useQuery({
    queryKey: key,
    // Phase 8 — G: large grids arrive page by page (fetchGridDetail keeps already-loaded pages on refetch).
    queryFn: () => fetchGridDetail(gridId, qc.getQueryData<GridDetailDTO>(key)),
    // Safety net behind the live stream while work is in flight.
    refetchInterval: (q) => (!q.state.data?.paged && q.state.data?.cells.some((c) => c.status === 'pending' || c.status === 'running') ? 12_000 : false),
  });
  const grid = gridQ.data;
  // Phase 8 — G: the grid's own projectId (null for a standalone table); the route's while loading.
  const projectId = grid ? grid.projectId ?? undefined : params.projectId;
  const standalone = !!grid && !grid.projectId;
  const backHref = projectId ? `/vault/${projectId}?tab=grids` : '/grids';
  const project = useQuery({ queryKey: ['project', projectId], queryFn: () => api.get<ProjectDTO>('/projects/' + projectId), enabled: !!projectId });
  const paging = useGridPaging(gridId, key);
  const [previewRowId, setPreviewRowId] = useState<string | null>(null);
  const [languageColumn, setLanguageColumn] = useState<GridColumnDTO | null>(null);
  const [groupFolderOpen, setGroupFolderOpen] = useState(false);
  const columnLangs = useColumnLanguages(gridId, !!grid?.columns.length);
  const columnLanguages = useMemo(() => new Map((columnLangs.data?.columns ?? []).filter((c) => c.language).map((c) => [c.columnId, c.language!])), [columnLangs.data]);
  // Phase 7 — B: overlay (marks, rows, settings), multi-select, filters, panels.
  const t = useTranslations('gridP7');
  const tp8 = useTranslations('gridP8');
  const tg = useTranslations('grid');
  const tShare = useTranslations('sharingP8');
  const tn = useTranslations('vaultL2.grid');
  const [shareOpen, setShareOpen] = useState(false);
  const router = useRouter();
  const search = useSearchParams();
  const me = useMe();
  const p7 = useGridOverlay(gridId);
  const overlay = p7.overlay;
  const canEdit = overlay ? overlay.permission !== 'view' : !!project.data && project.data.permission !== 'view';
  const loadMore = grid?.paged?.nextCursor ? () => { void paging.loadMore(); } : undefined; // Phase 8 — G
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // Phase 14 — P3: risk flags, risky-rows filter and density.
  const [riskOnly, setRiskOnly] = useState(false);
  const [riskColumn, setRiskColumn] = useState<GridColumnDTO | null>(null);
  const [density, setDensity] = useGridDensity();
  const [filter, setFilter] = useState<RowFilter>(() => ({ ...EMPTY_FILTER, assignee: search.get('assignee') === 'me' ? 'me' : '' }));
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [groupRow, setGroupRow] = useState<GridRowDTO | null>(null);
  const exportId = search.get('export');

  const [selectedCellId, setSelectedCellId] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [columnDialog, setColumnDialog] = useState<{ open: boolean; column: GridColumnDTO | null }>({ open: false, column: null });
  const [publishOpen, setPublishOpen] = useState(false);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [cite, setCite] = useState<{ citation: Citation; all: Citation[] } | null>(null);

  const closeCite = useCallback(() => setCite(null), []);
  // Phase 11 — J (F10): column edits and sync return a large grid's first page only. Keep the rows already loaded,
  // take the new columns and counts, and refetch the loaded pages for the new cells.
  const setGrid = useCallback((g: GridDetailDTO) => {
    const cur = qc.getQueryData<GridDetailDTO>(key);
    if (!g.paged || !cur?.paged) { qc.setQueryData(key, g); return; }
    const cols = new Set(g.columns.map((c) => c.id));
    qc.setQueryData<GridDetailDTO>(key, {
      ...cur, columns: g.columns, columnCount: g.columnCount, rowCount: g.rowCount, newFileCount: g.newFileCount, updatedAt: g.updatedAt,
      cells: cur.cells.filter((c) => cols.has(c.columnId)),
      paged: { ...cur.paged, totalRows: g.paged.totalRows },
    });
    void qc.invalidateQueries({ queryKey: key });
  }, [qc, key]);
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
    // Phase 8 — G: in a paged grid, events for rows not loaded yet are ignored, and refetches (which reload every
    // loaded page) are spaced out.
    const pagedNow = !!qc.getQueryData<GridDetailDTO>(key)?.paged;
    if ((unknown && !pagedNow) || settled) {
      if (refetchTimer.current) clearTimeout(refetchTimer.current);
      refetchTimer.current = setTimeout(() => qc.invalidateQueries({ queryKey: key }), pagedNow ? 5000 : unknown ? 300 : 1500);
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

  const doneCells = useMemo(() => grid?.cells.filter((c) => c.status === 'done').length ?? 0, [grid?.cells]);
  const risk = useGridRisk(gridId, doneCells);

  /** Rows matching the reviewer / flag / verification / star / risk filters (null = no filter). */
  const filteredRowIds = useMemo(() => {
    if (!grid || !(filter.assignee || filter.flag || filter.verified || filter.starred)) return null;
    const meId = me.data?.user.id;
    const ids = new Set<string>();
    for (const r of grid.rows) {
      const meta = p7.rows.get(r.id);
      const assignee = meta?.assigneeId ?? null;
      if (filter.assignee === 'me' && assignee !== meId) continue;
      if (filter.assignee === 'none' && assignee) continue;
      if (filter.assignee && filter.assignee !== 'me' && filter.assignee !== 'none' && assignee !== filter.assignee) continue;
      if (filter.starred && !meta?.starred) continue;
      const rowCells = grid.cells.filter((c) => c.rowId === r.id);
      if (filter.flag && !rowCells.some((c) => p7.marks.get(c.id)?.flag === filter.flag)) continue;
      if (filter.verified) {
        const all = rowCells.length > 0 && rowCells.every((c) => p7.marks.get(c.id)?.verified);
        if ((filter.verified === 'verified') !== all) continue;
      }
      ids.add(r.id);
    }
    return ids;
  }, [grid, filter, p7.rows, p7.marks, me.data?.user.id]);
  const visibleRowIds = useMemo(() => {
    if (!riskOnly) return filteredRowIds;
    return new Set([...(filteredRowIds ?? risk.riskyRowIds)].filter((id) => risk.riskyRowIds.has(id)));
  }, [filteredRowIds, riskOnly, risk.riskyRowIds]);

  /** Ctrl / Cmd / Shift-click toggles a cell in the multi-selection. */
  const onCellSelect = useCallback((cell: GridCellDTO, e: React.MouseEvent) => {
    if (!canEdit) return false;
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      setSelectedIds((s) => { const n = new Set(s); if (n.has(cell.id)) n.delete(cell.id); else n.add(cell.id); return n; });
      return true;
    }
    if (selectedIds.size) setSelectedIds(new Set());
    return false;
  }, [canEdit, selectedIds.size]);

  const toggleRowStar = useCallback(async (row: GridRowDTO) => {
    try {
      p7.set(await api.post(`/grids/${gridId}/rows/update`, { rowIds: [row.id], starred: !p7.rows.get(row.id)?.starred }));
    } catch (e) { toast.error(errMsg(e, t('rows.failed'))); }
  }, [gridId, p7, t]);
  const toggleGridStar = useMutation({
    mutationFn: () => (overlay?.starred ? api.del(`/grids/${gridId}/star`) : api.put<void>(`/grids/${gridId}/star`, {})),
    onSuccess: () => p7.refresh(),
  });
  const assignSelectedRows = useCallback(async (assigneeId: string | null) => {
    const rowIds = [...new Set(grid?.cells.filter((c) => selectedIds.has(c.id)).map((c) => c.rowId) ?? [])];
    if (!rowIds.length) return;
    try {
      p7.set(await api.post(`/grids/${gridId}/rows/update`, { rowIds, assigneeId }));
      toast.success(t('rows.assigned', { n: rowIds.length }));
    } catch (e) { toast.error(errMsg(e, t('rows.failed'))); }
  }, [grid?.cells, selectedIds, gridId, p7, t]);

  // ── Mutations ──
  const sync = useMutation({
    mutationFn: () => api.post<GridDetailDTO>(`/grids/${gridId}/sync`),
    onSuccess: (g) => {
      const added = g.rowCount - (grid?.rowCount ?? 0); // Phase 11 — J: a large grid's response holds one page of rows
      setGrid(g);
      toast.success(added > 0 ? tn('docsAdded', { count: added }) : tn('upToDate'));
    },
    onError: (e) => toast.error(errMsg(e, tn('syncFailed'))),
  });
  const run = useMutation({
    mutationFn: (cellIds: string[]) => api.post<void>(`/grids/${gridId}/run`, { cellIds }),
    onSuccess: (_d, cellIds) => {
      const ids = new Set(cellIds);
      qc.setQueryData<GridDetailDTO>(key, (g) => (g ? { ...g, cells: g.cells.map((c) => (ids.has(c.id) ? { ...c, status: 'pending', error: null } : c)) } : g));
    },
    onError: (e) => toast.error(errMsg(e, tn('runFailed'))),
  });
  const deleteColumn = useMutation({
    mutationFn: (colId: string) => api.del<GridDetailDTO>(`/grids/${gridId}/columns/${colId}`),
    onSuccess: (g) => { if (g) setGrid(g); else qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast.error(errMsg(e, tn('deleteColumnFailed'))),
  });

  if (gridQ.isError) {
    return (
      <div className="px-4 py-10 sm:px-8">
        <ErrorState
          title={tn('unavailable')}
          description={errMsg(gridQ.error, tn('loadFailed'))}
        />
        <div className="flex justify-center">
          <Link href={backHref} className={buttonVariants({ variant: 'secondary' })}>{projectId ? tn('backToProject') : tn('allTables')}</Link>
        </div>
      </div>
    );
  }

  const pct = stats.total ? Math.round(((stats.done + stats.failed) / stats.total) * 100) : 0;
  const isManager = overlay?.permission === 'owner' || overlay?.permission === 'admin';
  // One row of actions: the primary first, then the most used; the rest collapse into "More" as space runs out.
  const actions: ActionItem[] = grid ? [
    { id: 'add', label: tg('review.addColumn'), icon: <Plus className="h-4 w-4" />, variant: 'primary', hidden: !canEdit, onSelect: () => setColumnDialog({ open: true, column: null }) },
    {
      id: 'ask', label: tg('ask.title'), icon: <MessagesSquare className="h-4 w-4" />, priority: 3,
      onSelect: () => { setAskOpen((o) => !o); setActionsOpen(false); setSelectedCellId(null); },
    },
    { id: 'export', label: tn('export'), icon: <Download className="h-4 w-4" />, priority: 2, onSelect: () => setExportOpen(true) },
    {
      id: 'retry', label: tn('retryFailed'), icon: <RotateCw className="h-4 w-4" />, priority: 4, loading: run.isPending, hidden: !canEdit || stats.failed === 0,
      onSelect: () => run.mutate(grid.cells.filter((c) => c.status === 'error').map((c) => c.id)),
    },
    {
      id: 'sync', label: grid.newFileCount > 0 ? tn('syncCount', { count: grid.newFileCount }) : tn('sync'), icon: <RefreshCw className="h-4 w-4" />,
      priority: grid.newFileCount > 0 ? 5 : 1, loading: sync.isPending, hidden: !canEdit || standalone, onSelect: () => sync.mutate(),
    },
    { id: 'share', label: tShare('share'), icon: <Users className="h-4 w-4" />, hidden: !isManager, onSelect: () => setShareOpen(true) },
    {
      id: 'tableActions', label: t('actions.button'), icon: <Sparkles className="h-4 w-4" />, overflow: true, separatorBefore: true,
      hidden: !canEdit || !overlay?.features.table_actions,
      onSelect: () => { setActionsOpen((o) => !o); setAskOpen(false); setSelectedCellId(null); },
    },
    {
      id: 'instructions', label: t('instructions.button') + (overlay?.instructions ? ' •' : ''), icon: <ScrollText className="h-4 w-4" />, overflow: true,
      onSelect: () => setInstructionsOpen(true),
    },
    { id: 'group', label: tp8('groupFolder.button'), icon: <FolderTree className="h-4 w-4" />, overflow: true, hidden: !canEdit || standalone, onSelect: () => setGroupFolderOpen(true) },
    { id: 'publish', label: tn('publishWorkflow'), icon: <Workflow className="h-4 w-4" />, overflow: true, hidden: !canEdit, disabled: !grid.columns.length, onSelect: () => setPublishOpen(true) },
  ] : [];

  return (
    <div className="flex h-[calc(100dvh-var(--topbar-h))] min-h-0 flex-1 flex-col">
      <GridShimmerStyle />
      {/* Header: breadcrumb, title + meta, and one row of actions */}
      <header className="px-4 pb-3 pt-5 sm:px-8">
        <Breadcrumbs
          className="mb-2"
          items={standalone
            ? [{ label: tp8('standalone.back'), href: backHref }, { label: grid?.name ?? '…' }]
            : [{ label: tn('vault'), href: '/vault' }, { label: project.data?.name ?? tn('project'), href: backHref }, { label: grid?.name ?? '…' }]}
        />
        <div className="flex flex-col gap-3 md:flex-row md:items-end md:gap-6">
          <div className="min-w-0">
            {grid ? (
              <>
                <div className="flex min-w-0 items-center gap-1.5">
                  <h1 className="truncate font-display text-2xl text-fg" title={grid.name}>{grid.name}</h1>
                  <Button variant="ghost" size="icon-sm" onClick={() => toggleGridStar.mutate()} aria-pressed={!!overlay?.starred}
                    aria-label={overlay?.starred ? t('home.unstar') : t('home.star')} title={overlay?.starred ? t('home.unstar') : t('home.star')}>
                    <Star className={cn('h-4 w-4', overlay?.starred ? 'fill-current text-caution' : 'text-fg-subtle')} />
                  </Button>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-subtle" aria-live="polite">
                  <span className="tabular-nums">
                    {grid.paged ? tp8('paging.loaded', { loaded: grid.rows.length, total: grid.paged.totalRows }) : tn('documents', { count: grid.rows.length })} · {tn('columns', { count: grid.columns.length })}
                  </span>
                  {standalone && <Badge variant="outline">{tp8('standalone.badge')}</Badge>}
                  {stats.total > 0 && (stats.active > 0 ? (
                    <span className="flex items-center gap-2 tabular-nums text-fg-muted">
                      <StatusDot tone="accent" pulse />
                      <span className="h-1 w-20 overflow-hidden rounded-full bg-surface-3"><span className="block h-full bg-accent transition-all duration-150" style={{ width: pct + '%' }} /></span>
                      {tn('cellsProgress', { done: stats.done + stats.failed, total: stats.total })}
                    </span>
                  ) : (
                    <StatusDot tone="positive" label={tn('allComplete')} className="text-xs" />
                  ))}
                  {stats.failed > 0 && <StatusDot tone="negative" label={tn('failedCount', { count: stats.failed })} className="text-xs text-negative" />}
                  {overlay?.instructions && (
                    <button type="button" onClick={() => setInstructionsOpen(true)} className="inline-flex items-center gap-1 rounded-md transition-colors hover:text-fg" title={overlay.instructions}>
                      <ScrollText className="h-3.5 w-3.5" />{t('instructions.button')}
                    </button>
                  )}
                </div>
              </>
            ) : (
              <><Skeleton className="h-7 w-64" /><Skeleton className="mt-2 h-3.5 w-48" /></>
            )}
          </div>
          {grid && <ActionBar actions={actions} className="w-full flex-none md:w-auto md:min-w-[120px] md:flex-1" />}
        </div>
      </header>

      {grid && grid.rows.length > 0 && (
        <RowFilterBar value={filter} onChange={setFilter} members={overlay?.members ?? []} meId={me.data?.user.id}
          shown={visibleRowIds ? visibleRowIds.size : grid.rows.length} total={grid.rows.length} />
      )}
      {grid && grid.rows.length > 0 && grid.columns.length > 0 && (
        <GridRiskBar gridId={gridId} risk={risk.data} riskOnly={riskOnly} onRiskOnly={setRiskOnly} density={density} onDensity={setDensity} canEdit={canEdit} />
      )}
      {/* Phase 14 — F1: once every cell is done, suggest what usually comes next. */}
      {grid && canEdit && stats.total > 0 && stats.active === 0 && !selectedIds.size && (
        <GridNextSteps
          gridId={gridId} gridName={grid.name} projectId={projectId ?? null} rowCount={grid.paged?.totalRows ?? grid.rows.length}
          onExport={() => setExportOpen(true)} onAsk={() => { setAskOpen(true); setActionsOpen(false); setSelectedCellId(null); }}
        />
      )}
      {exportId && <ExportReadyBanner gridId={gridId} exportId={exportId} onDismiss={() => router.replace(projectId ? `/vault/${projectId}/grids/${gridId}` : `/grids/${gridId}`)} />}
      {selectedIds.size > 0 && (
        <BulkBar
          gridId={gridId}
          cellIds={[...selectedIds]}
          onClear={() => setSelectedIds(new Set())}
          onDone={(r, action) => {
            if (action === 'rerun') qc.invalidateQueries({ queryKey: key });
            else p7.patchMarks(r.marks);
          }}
          assign={(overlay?.members.length ?? 0) > 0 && (
            <label className="flex items-center gap-2 text-xs text-fg-muted">
              <span className="whitespace-nowrap">{t('rows.assignSelected')}</span>
              <Select className="h-7 w-40 text-xs" defaultValue="" aria-label={t('rows.assignSelected')}
                onChange={(e) => { const v = e.target.value; if (v) void assignSelectedRows(v === 'none' ? null : v); e.target.value = ''; }}>
                <option value="">…</option>
                <option value="none">{t('filters.unassigned')}</option>
                {overlay!.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </Select>
            </label>
          )}
        />
      )}

      {/* Body */}
      <div className="flex min-h-0 flex-1">
        {!grid ? (
          <div className="flex-1 border-t border-border"><SkeletonRows rows={10} /></div>
        ) : grid.rows.length === 0 ? (
          <div className="flex-1 border-t border-border">
            <EmptyState
              icon={<Table2 />}
              title={tn('noDocs')}
              description={standalone ? tp8('standalone.empty') : tn('noDocsDesc')}
              action={canEdit && !standalone && <Button loading={sync.isPending} onClick={() => sync.mutate()}><RefreshCw className="h-4 w-4" />{tn('syncFiles')}</Button>}
            />
          </div>
        ) : grid.columns.length === 0 ? (
          <div className="flex-1 border-t border-border">
            <EmptyState
              icon={<Table2 />}
              title={tn('addFirstColumn')}
              description={tn('addFirstColumnDesc')}
              action={canEdit && <Button onClick={() => setColumnDialog({ open: true, column: null })}><Plus className="h-4 w-4" />{tg('review.addColumn')}</Button>}
            />
          </div>
        ) : (
          <ReviewGrid
            grid={grid}
            cellMap={cellMap}
            selectedCellId={selectedCellId}
            canEdit={canEdit}
            onCellClick={(c) => { setSelectedCellId(c.id); setAskOpen(false); setActionsOpen(false); }}
            marks={p7.marks}
            rowMeta={p7.rows}
            members={overlay?.members}
            selectedIds={selectedIds}
            visibleRowIds={visibleRowIds}
            onCellSelect={onCellSelect}
            onToggleStar={canEdit ? toggleRowStar : undefined}
            onGroupRow={setGroupRow}
            onEndReached={loadMore}
            onPreviewRow={(r) => setPreviewRowId(r.id)}
            onColumnLanguage={canEdit ? setLanguageColumn : undefined}
            columnLanguages={columnLanguages}
            cellRisks={risk.cellRisks}
            rowRisks={risk.rowRisks}
            riskColumns={risk.riskColumns}
            onRiskRule={canEdit ? setRiskColumn : undefined}
            density={density}
            onOpenFile={setOpenFile}
            onAddColumn={() => setColumnDialog({ open: true, column: null })}
            onEditColumn={(column) => setColumnDialog({ open: true, column })}
            onRerunColumn={(col) => run.mutate(grid.cells.filter((c) => c.columnId === col.id).map((c) => c.id))}
            onDeleteColumn={(col) => { void confirmAsync(tn('confirmDeleteColumn', { title: col.title })).then((ok) => { if (ok) deleteColumn.mutate(col.id); }); }}
          />
        )}

        <RiskRuleDialog gridId={gridId} column={riskColumn} current={risk.data?.rules.find((r) => r.columnId === riskColumn?.id)?.rule ?? null} onClose={() => setRiskColumn(null)} />
        {grid && selectedCell && !askOpen && !actionsOpen && (
          <CellPanel
            gridId={gridId}
            cell={selectedCell}
            column={grid.columns.find((c) => c.id === selectedCell.columnId)}
            row={grid.rows.find((r) => r.id === selectedCell.rowId)}
            canEdit={canEdit}
            onClose={() => setSelectedCellId(null)}
            onCite={(citation, all) => setCite({ citation, all })}
            onCellChange={patchCell}
            mark={p7.marks.get(selectedCell.id)}
            onMark={(m) => p7.patchMarks([m])}
          />
        )}
        {grid && actionsOpen && (
          <TableActionsPanel gridId={gridId} onClose={() => setActionsOpen(false)}
            onApplied={() => { qc.invalidateQueries({ queryKey: key }); p7.refresh(); }} />
        )}
        {grid && askOpen && <AskGridPanel gridId={gridId} onClose={() => setAskOpen(false)} onCite={(citation, all) => setCite({ citation, all })} />}
      </div>

      {grid && (
        <>
          {columnDialog.open && (
            <ColumnDialog
              grid={grid}
              column={columnDialog.column}
              open
              onOpenChange={(open) => setColumnDialog((s) => ({ ...s, open }))}
              onSaved={setGrid}
            />
          )}
          {publishOpen && <PublishWorkflowDialog grid={grid} open onOpenChange={setPublishOpen} />}
          {instructionsOpen && (
            <InstructionsDialog gridId={gridId} initial={overlay?.instructions ?? ''} canEdit={canEdit} open
              onOpenChange={setInstructionsOpen} onSaved={(instructions) => { if (overlay) p7.set({ ...overlay, instructions }); }} />
          )}
          {exportOpen && <ExportDialog grid={grid} projectId={projectId} cellLimit={overlay?.exportSyncCellLimit ?? 5000} open onOpenChange={setExportOpen} />}
          {isManager && shareOpen && <ShareDialogP8 resourceType="grid" resourceId={gridId} title={grid.name} open onOpenChange={setShareOpen} />}
          {groupRow && (
            <GroupFilesDialog grid={grid} row={groupRow} overlay={overlay} open onOpenChange={(o) => { if (!o) setGroupRow(null); }}
              onSaved={(o) => { p7.set(o); qc.invalidateQueries({ queryKey: key }); }} />
          )}
        </>
      )}
      {/* Phase 8 — G: row previewer, column language, folder → file groups, paging status */}
      {grid?.paged?.nextCursor && paging.loadingMore && (
        <div className="anim-fade-in pointer-events-none fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-xs text-fg-muted shadow-pop" role="status">
          <Spinner className="h-3.5 w-3.5" />{tp8('paging.loading')}
        </div>
      )}
      {previewRowId && <RowPreviewer gridId={gridId} rowId={previewRowId} onClose={() => setPreviewRowId(null)} onNavigate={setPreviewRowId} />}
      {languageColumn && (
        <ColumnLanguageDialog gridId={gridId} column={languageColumn} onOpenChange={(o) => { if (!o) setLanguageColumn(null); }}
          onSaved={() => { qc.invalidateQueries({ queryKey: key }); columnLangs.refetch(); }} />
      )}
      {projectId && groupFolderOpen && <GroupFolderDialog gridId={gridId} projectId={projectId} open onOpenChange={setGroupFolderOpen}
        onDone={() => { qc.invalidateQueries({ queryKey: key }); p7.refresh(); }} />}
      {openFile && <FileDrawer fileId={openFile} onClose={() => setOpenFile(null)} />}
      {cite && <SourceOverlay cite={cite} onClose={closeCite} />}
    </div>
  );
}

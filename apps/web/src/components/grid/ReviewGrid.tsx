'use client';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronDown, Languages, Layers, Maximize2, Pencil, Plus, RotateCw, ShieldAlert, Star, Trash2 } from 'lucide-react';
import type { GridRiskLevel } from '@edura/shared';
import type { GridCellDTO, GridColumnDTO, GridDetailDTO, GridMemberDTO, GridRowDTO } from '@edura/shared';
import { CellMarkIcons, FlagBar } from '@/components/grid-p7/CellState';
import type { MarkMap, RowMetaMap } from '@/components/grid-p7/overlay';
import { FileIcon, Menu, MenuItem, MenuSeparator } from '@/components/vault/shared';
import { cn } from '@/lib/utils';
import { CellContent, cellKey } from './cells';

const DOC_W = 280;
const COL_W = 248;
const ADD_W = 132;
/** Phase 14 — P3: row height per density (compact scans more rows; relaxed shows more of each answer). */
export type GridDensity = 'compact' | 'comfortable' | 'relaxed';
const ROW_HEIGHTS: Record<GridDensity, number> = { compact: 36, comfortable: 52, relaxed: 84 };
const RISK_TINT: Record<GridRiskLevel, string> = { red: 'bg-negative/10', amber: 'bg-caution/10', green: '' };
const RISK_BAR: Record<GridRiskLevel, string> = { red: 'bg-negative', amber: 'bg-caution', green: 'bg-positive/60' };
const HEAD_H = 36;

export interface ReviewGridProps {
  grid: GridDetailDTO;
  cellMap: Map<string, GridCellDTO>;
  selectedCellId?: string | null;
  canEdit: boolean;
  onCellClick: (cell: GridCellDTO) => void;
  onOpenFile: (fileId: string) => void;
  onEditColumn: (col: GridColumnDTO) => void;
  onRerunColumn: (col: GridColumnDTO) => void;
  onDeleteColumn: (col: GridColumnDTO) => void;
  onAddColumn: () => void;
  // Phase 7 — B: cell marks, row meta, multi-select, row filters, stars and file groups.
  marks?: MarkMap;
  rowMeta?: RowMetaMap;
  members?: GridMemberDTO[];
  selectedIds?: Set<string>;
  visibleRowIds?: Set<string> | null;
  /** Returns true when the click was a multi-select gesture (then the cell panel is not opened). */
  onCellSelect?: (cell: GridCellDTO, e: React.MouseEvent) => boolean;
  onToggleStar?: (row: GridRowDTO) => void;
  onGroupRow?: (row: GridRowDTO) => void;
  // Phase 8 — G: large-grid paging, full-screen row previewer, per-column answer language.
  /** Called when the user scrolls near the last loaded row (load the next page). */
  onEndReached?: () => void;
  onPreviewRow?: (row: GridRowDTO) => void;
  onColumnLanguage?: (col: GridColumnDTO) => void;
  /** Column id → answer language code (shown in the header). */
  columnLanguages?: Map<string, string>;
  // Phase 14 — P3: risk flags and density.
  /** Cell id → risk of that answer under its column's rule. */
  cellRisks?: Map<string, { level: GridRiskLevel; reason: string }>;
  /** Row id → worst level of the row. */
  rowRisks?: Map<string, GridRiskLevel | null>;
  /** Columns that carry a risk rule (marked in the header). */
  riskColumns?: Set<string>;
  onRiskRule?: (col: GridColumnDTO) => void;
  density?: GridDensity;
}

export function ReviewGrid(props: ReviewGridProps) {
  const { grid, cellMap, selectedCellId, canEdit, onCellClick, onOpenFile, onEditColumn, onRerunColumn, onDeleteColumn, onAddColumn } = props;
  const { marks, rowMeta, members, selectedIds, visibleRowIds, onCellSelect, onToggleStar, onGroupRow } = props;
  const { onEndReached, onPreviewRow, onColumnLanguage, columnLanguages } = props; // Phase 8 — G
  const { cellRisks, rowRisks, riskColumns, onRiskRule, density = 'comfortable' } = props; // Phase 14 — P3
  const ROW_H = ROW_HEIGHTS[density];
  const tr = useTranslations('gridRiskP14');
  const t = useTranslations('grid.review');
  const tg = useTranslations('grid');
  const scrollRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(
    () => [...grid.rows].filter((r) => !visibleRowIds || visibleRowIds.has(r.id)).sort((a, b) => a.ordinal - b.ordinal),
    [grid.rows, visibleRowIds],
  );
  const gridCols = useMemo(() => [...grid.columns].sort((a, b) => a.ordinal - b.ordinal), [grid.columns]);

  const columns = useMemo<ColumnDef<GridRowDTO>[]>(
    () => [
      {
        id: '__doc',
        size: DOC_W,
        header: () => <span className="px-3 text-2xs font-medium uppercase tracking-[0.04em] text-fg-subtle">{t('document')}</span>,
        cell: ({ row }) => {
          const meta = rowMeta?.get(row.original.id);
          const assignee = meta?.assigneeId ? members?.find((m) => m.id === meta.assigneeId) : undefined;
          const group = meta?.groupFiles ?? [];
          const rowRisk = rowRisks?.get(row.original.id);
          return (
            <div className="group/doc relative flex h-full w-full items-center transition-colors hover:bg-surface-raised">
              {rowRisk && rowRisk !== 'green' && <span className={cn('absolute inset-y-1 left-0 w-1 rounded-r', RISK_BAR[rowRisk])} title={tr(`level.${rowRisk}`)} aria-label={tr(`level.${rowRisk}`)} />}
              <button
                type="button"
                onClick={() => onOpenFile(row.original.fileId)}
                title={[row.original.fileName, ...group.map((g) => g.fileName)].join(', ')}
                className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3 text-left focus-visible:-outline-offset-2"
              >
                <span className="w-6 shrink-0 text-right text-2xs tabular-nums text-fg-subtle">{row.index + 1}</span>
                <FileIcon ext={row.original.fileName.slice(row.original.fileName.lastIndexOf('.') + 1)} />
                <span className="min-w-0 flex-1">
                  <span className="line-clamp-1 break-all text-ui font-medium leading-snug text-fg group-hover/doc:underline group-hover/doc:underline-offset-2">{row.original.fileName}</span>
                  {(group.length > 0 || assignee) && (
                    <span className="mt-0.5 flex items-center gap-2 text-2xs text-fg-subtle">
                      {group.length > 0 && <span className="flex items-center gap-0.5"><Layers className="h-3 w-3" />+{group.length}</span>}
                      {assignee && <span className="truncate">@{assignee.name}</span>}
                    </span>
                  )}
                </span>
              </button>
              {onToggleStar && (
                <button type="button" onClick={() => onToggleStar(row.original)} aria-pressed={!!meta?.starred} aria-label={meta?.starred ? t('unstarRow') : t('starRow')}
                  className={cn('shrink-0 rounded-md p-1 transition-colors hover:bg-surface-2', meta?.starred ? 'text-caution' : 'text-fg-subtle opacity-0 hover:text-fg group-hover/doc:opacity-100 focus-visible:opacity-100')}>
                  <Star className={cn('h-3.5 w-3.5', meta?.starred && 'fill-current')} />
                </button>
              )}
              {onPreviewRow && (
                <button type="button" onClick={() => onPreviewRow(row.original)} aria-label={t('openRowPreview')} title={t('openRowPreview')}
                  className="shrink-0 rounded-md p-1 text-fg-subtle opacity-0 transition-colors hover:bg-surface-2 hover:text-fg group-hover/doc:opacity-100 focus-visible:opacity-100">
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              )}
              {onGroupRow && canEdit && (
                <button type="button" onClick={() => onGroupRow(row.original)} aria-label={t('groupFiles')}
                  className="mr-1 shrink-0 rounded-md p-1 text-fg-subtle opacity-0 transition-colors hover:bg-surface-2 hover:text-fg group-hover/doc:opacity-100 focus-visible:opacity-100">
                  <Layers className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        },
      },
      ...gridCols.map<ColumnDef<GridRowDTO>>((col) => ({
        id: col.id,
        size: COL_W,
        header: () => (
          <div className="group/head flex h-full w-full items-center gap-1.5 pl-3 pr-1">
            <div className="min-w-0 flex-1" title={col.prompt}>
              <div className="truncate text-xs font-semibold text-fg">{col.title}</div>
            </div>
            {riskColumns?.has(col.id) && <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-caution" aria-label={tr('hasRule')} />}
            {columnLanguages?.get(col.id) && <span className="shrink-0 text-2xs font-medium uppercase text-accent" title={t('answerLanguage')}>{columnLanguages.get(col.id)}</span>}
            <span className="shrink-0 text-2xs text-fg-subtle">{tg(`columnType.${col.type}`)}</span>
            {canEdit && (
              <Menu
                trigger={
                  <button type="button" aria-label={t('columnOptions', { title: col.title })} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-surface-3 hover:text-fg data-[state=open]:bg-surface-3 data-[state=open]:text-fg">
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                }
              >
                <MenuItem icon={<Pencil />} onSelect={() => onEditColumn(col)}>{t('editColumn')}</MenuItem>
                <MenuItem icon={<RotateCw />} onSelect={() => onRerunColumn(col)}>{t('rerunColumn')}</MenuItem>
                {onColumnLanguage && <MenuItem icon={<Languages />} onSelect={() => onColumnLanguage(col)}>{t('answerLanguageMenu')}</MenuItem>}
                {onRiskRule && <MenuItem icon={<ShieldAlert />} onSelect={() => onRiskRule(col)}>{tr('menu')}</MenuItem>}
                <MenuSeparator />
                <MenuItem icon={<Trash2 />} danger onSelect={() => onDeleteColumn(col)}>{t('deleteColumn')}</MenuItem>
              </Menu>
            )}
          </div>
        ),
        cell: ({ row }) => {
          const cell = cellMap.get(cellKey(row.original.id, col.id));
          const mark = cell ? marks?.get(cell.id) : undefined;
          const multi = !!cell && !!selectedIds?.has(cell.id);
          const risk = cell ? cellRisks?.get(cell.id) : undefined;
          return (
            <button
              type="button"
              disabled={!cell}
              onClick={(e) => { if (!cell) return; if (onCellSelect?.(cell, e)) return; onCellClick(cell); }}
              aria-label={`${col.title}: ${row.original.fileName}${risk && risk.level !== 'green' ? ` (${tr(`level.${risk.level}`)})` : ''}`}
              title={risk && risk.level !== 'green' ? `${tr(`level.${risk.level}`)}: ${risk.reason}` : undefined}
              aria-pressed={multi || undefined}
              className={cn(
                'relative flex h-full w-full items-center gap-1.5 px-3 text-left transition-colors duration-100 hover:bg-surface-raised focus-visible:-outline-offset-2',
                cell && cell.id === selectedCellId && 'bg-accent-soft/60 ring-1 ring-inset ring-accent hover:bg-accent-soft/60',
                multi && 'bg-accent-soft/60 ring-2 ring-inset ring-accent',
                risk && RISK_TINT[risk.level],
                density === 'relaxed' && 'items-start py-2',
              )}
            >
              <FlagBar flag={mark?.flag} />
              {risk && risk.level !== 'green' && <span className={cn('h-2 w-2 shrink-0 rounded-full', RISK_BAR[risk.level])} aria-hidden />}
              <CellContent cell={cell} type={col.type} />
              <CellMarkIcons mark={mark} />
            </button>
          );
        },
      })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gridCols, cellMap, selectedCellId, canEdit, marks, rowMeta, members, selectedIds, onPreviewRow, onColumnLanguage, columnLanguages, t, tg, cellRisks, rowRisks, riskColumns, onRiskRule, density, tr],
  );

  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), getRowId: (r) => r.id });
  const tableRows = table.getRowModel().rows;
  const virtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
  });
  // Phase 14 — P3: re-measure when the density changes.
  useEffect(() => { virtualizer.measure(); }, [ROW_H, virtualizer]);
  const totalWidth = DOC_W + gridCols.length * COL_W + (canEdit ? ADD_W : 0);
  // Phase 8 — G: ask for the next page when the last rendered row is within 20 of the loaded end.
  const lastIndex = virtualizer.getVirtualItems().at(-1)?.index ?? -1;
  useEffect(() => {
    if (onEndReached && tableRows.length > 0 && lastIndex >= tableRows.length - 20) onEndReached();
  }, [onEndReached, lastIndex, tableRows.length]);

  return (
    <div ref={scrollRef} className="relative min-h-0 min-w-0 flex-1 overflow-auto border-t border-border bg-surface" role="grid" aria-rowcount={rows.length} aria-colcount={gridCols.length + 1}>
      <div style={{ width: totalWidth, minWidth: '100%' }}>
        {/* Header */}
        <div role="row" className="sticky top-0 z-20 flex border-b border-border bg-surface-raised" style={{ height: HEAD_H }}>
          {table.getHeaderGroups()[0]?.headers.map((h, i) => (
            <div
              key={h.id}
              role="columnheader"
              style={{ width: h.getSize() }}
              className={cn('flex shrink-0 items-center border-r border-border bg-surface-raised', i === 0 && 'sticky left-0 z-10 border-r-border-strong')}
            >
              {flexRender(h.column.columnDef.header, h.getContext())}
            </div>
          ))}
          {canEdit && (
            <div style={{ width: ADD_W }} className="flex shrink-0 items-center px-2">
              <button type="button" onClick={onAddColumn} className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-fg-muted transition-colors hover:bg-surface-3 hover:text-fg">
                <Plus className="h-3.5 w-3.5" />{t('addColumn')}
              </button>
            </div>
          )}
        </div>

        {/* Body (row-virtualised) */}
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((v) => {
            const row = tableRows[v.index]!;
            return (
              <div
                key={row.id}
                role="row"
                aria-rowindex={v.index + 1}
                className="group/row absolute left-0 flex w-full border-b border-border"
                style={{ height: ROW_H, transform: `translateY(${v.start}px)` }}
              >
                {row.getVisibleCells().map((c, i) => (
                  <div
                    key={c.id}
                    role="gridcell"
                    style={{ width: c.column.getSize() }}
                    className={cn('shrink-0 border-r border-border', i === 0 && 'sticky left-0 z-10 border-r-border-strong bg-surface')}
                  >
                    {flexRender(c.column.columnDef.cell, c.getContext())}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

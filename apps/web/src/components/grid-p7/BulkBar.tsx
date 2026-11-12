'use client';
// Phase 7 — B7 multi-select actions and B8 row filters.
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Filter, Lock, LockOpen, RotateCw, Star, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { GRID_CELL_FLAGS, type BulkCellResultDTO, type GridCellFlag, type GridMemberDTO } from '@edura/shared';
import { ActionBar, Button, ToolbarSeparator } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Select, errMsg } from '@/components/vault/shared';
import { FlagPicker } from './CellState';
import { filterActive, type RowFilter } from './overlay';

export function BulkBar({ gridId, cellIds, onDone, onClear, assign }: {
  gridId: string; cellIds: string[]; onDone: (r: BulkCellResultDTO, action: string) => void; onClear: () => void;
  /** Optional extra control (assign the selected rows to a reviewer). */
  assign?: React.ReactNode;
}) {
  const t = useTranslations('gridP7');
  const bulk = useMutation({
    mutationFn: (body: { action: string; flag?: GridCellFlag }) => api.post<BulkCellResultDTO>(`/grids/${gridId}/cells/bulk`, { cellIds, ...body }),
    onSuccess: (r, v) => {
      onDone(r, v.action);
      toast.success(v.action === 'rerun'
        ? t('bulk.rerunDone', { n: r.rerun, skipped: r.skipped })
        : t('bulk.done', { n: r.updated }));
    },
    onError: (e) => toast.error(errMsg(e, t('bulk.failed'))),
  });
  if (!cellIds.length) return null;
  const busy = bulk.isPending;
  return (
    <div role="toolbar" aria-label={t('bulk.label')}
      className="anim-fade-in mx-4 mb-2 flex items-center gap-2 rounded-lg border border-accent/30 bg-accent-soft/50 py-1.5 pl-3 pr-1.5 sm:mx-8">
      <ActionBar
        leading={(
          <>
            <span className="whitespace-nowrap text-ui font-medium text-fg">{t('bulk.selected', { n: cellIds.length })}</span>
            <ToolbarSeparator />
            <FlagPicker value={null} disabled={busy} onPick={(f) => bulk.mutate(f ? { action: 'flag', flag: f } : { action: 'unflag' })} />
            {assign && <><ToolbarSeparator />{assign}</>}
            <span className="hidden whitespace-nowrap text-xs text-fg-subtle xl:inline">{t('bulk.hint')}</span>
          </>
        )}
        actions={[
          { id: 'verify', label: t('cell.verify'), icon: <CheckCircle2 className="h-4 w-4" />, disabled: busy, onSelect: () => bulk.mutate({ action: 'verify' }) },
          { id: 'lock', label: t('cell.lock'), icon: <Lock className="h-4 w-4" />, disabled: busy, onSelect: () => bulk.mutate({ action: 'lock' }) },
          {
            id: 'rerun', label: t('bulk.rerun'), icon: <RotateCw className="h-4 w-4" />, disabled: busy && bulk.variables?.action !== 'rerun',
            loading: busy && bulk.variables?.action === 'rerun', onSelect: () => bulk.mutate({ action: 'rerun' }),
          },
          { id: 'unverify', label: t('bulk.unverify'), overflow: true, disabled: busy, onSelect: () => bulk.mutate({ action: 'unverify' }) },
          { id: 'unlock', label: t('bulk.unlock'), icon: <LockOpen className="h-4 w-4" />, overflow: true, disabled: busy, onSelect: () => bulk.mutate({ action: 'unlock' }) },
          { id: 'unflag', label: t('bulk.unflag'), overflow: true, disabled: busy, onSelect: () => bulk.mutate({ action: 'unflag' }) },
        ]}
      />
      <Button variant="ghost" size="icon-sm" onClick={onClear} aria-label={t('bulk.clear')} title={t('bulk.clear')}><X className="h-4 w-4" /></Button>
    </div>
  );
}

export function RowFilterBar({ value, onChange, members, meId, shown, total }: {
  value: RowFilter; onChange: (f: RowFilter) => void; members: GridMemberDTO[]; meId?: string; shown: number; total: number;
}) {
  const t = useTranslations('gridP7');
  const active = filterActive(value);
  const on = (v: string | boolean) => (v ? 'border-border-strong bg-surface-2 text-fg' : 'text-fg-muted');
  return (
    <div className="flex items-center gap-2 overflow-x-auto px-4 pb-3 sm:px-8">
      <Filter className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
      <Select aria-label={t('filters.reviewer')} value={value.assignee} onChange={(e) => onChange({ ...value, assignee: e.target.value })}
        className={cn('h-9 w-auto min-w-28 max-w-56 shrink-0 text-base sm:h-7 sm:text-xs', on(value.assignee))}>
        <option value="">{t('filters.anyReviewer')}</option>
        {meId && <option value="me">{t('filters.assignedToMe')}</option>}
        <option value="none">{t('filters.unassigned')}</option>
        {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </Select>
      <Select aria-label={t('filters.flag')} value={value.flag} onChange={(e) => onChange({ ...value, flag: e.target.value as GridCellFlag | '' })}
        className={cn('h-9 w-auto min-w-28 max-w-56 shrink-0 text-base sm:h-7 sm:text-xs', on(value.flag))}>
        <option value="">{t('filters.anyFlag')}</option>
        {GRID_CELL_FLAGS.map((f) => <option key={f} value={f}>{t(`flags.${f}`)}</option>)}
      </Select>
      <Select aria-label={t('filters.verified')} value={value.verified} onChange={(e) => onChange({ ...value, verified: e.target.value as RowFilter['verified'] })}
        className={cn('h-9 w-auto min-w-28 max-w-56 shrink-0 text-base sm:h-7 sm:text-xs', on(value.verified))}>
        <option value="">{t('filters.anyVerification')}</option>
        <option value="verified">{t('filters.fullyVerified')}</option>
        <option value="unverified">{t('filters.needsReview')}</option>
      </Select>
      <button type="button" aria-pressed={value.starred} onClick={() => onChange({ ...value, starred: !value.starred })}
        className={cn('flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-ui sm:h-7 sm:px-2 sm:text-xs transition-colors duration-150 hover:border-border-strong', on(value.starred))}>
        <Star className={cn('h-3.5 w-3.5', value.starred ? 'fill-current text-caution' : 'text-fg-subtle')} />{t('filters.starred')}
      </button>
      {active && (
        <>
          <span className="shrink-0 whitespace-nowrap pl-1 text-xs tabular-nums text-fg-subtle">{t('filters.showing', { shown, total })}</span>
          <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={() => onChange({ assignee: '', flag: '', verified: '', starred: false })}>
            {t('filters.clear')}
          </Button>
        </>
      )}
    </div>
  );
}

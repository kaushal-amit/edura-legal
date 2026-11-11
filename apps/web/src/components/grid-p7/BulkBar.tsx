'use client';
// Phase 7 — B7 multi-select actions and B8 row filters.
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Filter, Lock, LockOpen, RotateCw, Star, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { GRID_CELL_FLAGS, type BulkCellResultDTO, type GridCellFlag, type GridMemberDTO } from '@edura/shared';
import { Button } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Select, errMsg } from '@/components/vault/shared';
import { FlagPicker } from './CellState';
import { filterActive, type RowFilter } from './overlay';

export function BulkBar({ gridId, cellIds, onDone, onClear }: {
  gridId: string; cellIds: string[]; onDone: (r: BulkCellResultDTO, action: string) => void; onClear: () => void;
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
  return (
    <div role="toolbar" aria-label={t('bulk.label')} className="mx-6 mb-2 flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-accent/40 bg-accent-soft px-3 py-1.5 text-sm">
      <span className="font-medium">{t('bulk.selected', { n: cellIds.length })}</span>
      <Button size="sm" variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate({ action: 'verify' })}><CheckCircle2 className="h-3.5 w-3.5" />{t('cell.verify')}</Button>
      <Button size="sm" variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate({ action: 'unverify' })}>{t('bulk.unverify')}</Button>
      <Button size="sm" variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate({ action: 'lock' })}><Lock className="h-3.5 w-3.5" />{t('cell.lock')}</Button>
      <Button size="sm" variant="secondary" disabled={bulk.isPending} onClick={() => bulk.mutate({ action: 'unlock' })}><LockOpen className="h-3.5 w-3.5" />{t('bulk.unlock')}</Button>
      <FlagPicker value={null} disabled={bulk.isPending} onPick={(f) => bulk.mutate(f ? { action: 'flag', flag: f } : { action: 'unflag' })} />
      <Button size="sm" variant="ghost" disabled={bulk.isPending} onClick={() => bulk.mutate({ action: 'unflag' })}>{t('bulk.unflag')}</Button>
      <Button size="sm" variant="secondary" loading={bulk.isPending && bulk.variables?.action === 'rerun'} onClick={() => bulk.mutate({ action: 'rerun' })}>
        <RotateCw className="h-3.5 w-3.5" />{t('bulk.rerun')}
      </Button>
      <span className="ml-auto text-xs text-fg-muted">{t('bulk.hint')}</span>
      <button type="button" onClick={onClear} aria-label={t('bulk.clear')} className="rounded p-1 text-fg-muted hover:text-fg"><X className="h-4 w-4" /></button>
    </div>
  );
}

export function RowFilterBar({ value, onChange, members, meId, shown, total }: {
  value: RowFilter; onChange: (f: RowFilter) => void; members: GridMemberDTO[]; meId?: string; shown: number; total: number;
}) {
  const t = useTranslations('gridP7');
  return (
    <div className="flex flex-wrap items-center gap-2 px-6 pb-2 text-xs">
      <Filter className="h-3.5 w-3.5 text-fg-subtle" aria-hidden />
      <Select aria-label={t('filters.reviewer')} value={value.assignee} onChange={(e) => onChange({ ...value, assignee: e.target.value })} className="h-7 w-44 text-xs">
        <option value="">{t('filters.anyReviewer')}</option>
        {meId && <option value="me">{t('filters.assignedToMe')}</option>}
        <option value="none">{t('filters.unassigned')}</option>
        {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </Select>
      <Select aria-label={t('filters.flag')} value={value.flag} onChange={(e) => onChange({ ...value, flag: e.target.value as GridCellFlag | '' })} className="h-7 w-32 text-xs">
        <option value="">{t('filters.anyFlag')}</option>
        {GRID_CELL_FLAGS.map((f) => <option key={f} value={f}>{t(`flags.${f}`)}</option>)}
      </Select>
      <Select aria-label={t('filters.verified')} value={value.verified} onChange={(e) => onChange({ ...value, verified: e.target.value as RowFilter['verified'] })} className="h-7 w-36 text-xs">
        <option value="">{t('filters.anyVerification')}</option>
        <option value="verified">{t('filters.fullyVerified')}</option>
        <option value="unverified">{t('filters.needsReview')}</option>
      </Select>
      <button type="button" aria-pressed={value.starred} onClick={() => onChange({ ...value, starred: !value.starred })}
        className={cn('flex h-7 items-center gap-1 rounded border border-border px-2', value.starred ? 'bg-accent-soft text-fg' : 'text-fg-muted hover:bg-surface-2')}>
        <Star className={cn('h-3.5 w-3.5', value.starred && 'fill-current text-amber-500')} />{t('filters.starred')}
      </button>
      {filterActive(value) && (
        <>
          <span className="text-fg-muted">{t('filters.showing', { shown, total })}</span>
          <button type="button" className="text-accent hover:underline" onClick={() => onChange({ assignee: '', flag: '', verified: '', starred: false })}>{t('filters.clear')}</button>
        </>
      )}
    </div>
  );
}

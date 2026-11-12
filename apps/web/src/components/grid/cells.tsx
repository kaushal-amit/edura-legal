'use client';
import { AlertCircle, Pencil } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { GridCellDTO, GridColumnType, Verdict } from '@edura/shared';
import { cn } from '@/lib/utils';

export const cellKey = (rowId: string, columnId: string) => rowId + ':' + columnId;

const VERDICT_STYLES: Record<Verdict, { chip: string; dot: string }> = {
  positive: { chip: 'bg-positive-soft text-positive', dot: 'bg-positive' },
  caution: { chip: 'bg-caution-soft text-caution', dot: 'bg-caution' },
  negative: { chip: 'bg-negative-soft text-negative', dot: 'bg-negative' },
  neutral: { chip: 'bg-surface-2 text-fg-muted', dot: 'bg-fg-subtle' },
};

export function VerdictChip({ verdict, children, className }: { verdict: Verdict; children?: React.ReactNode; className?: string }) {
  const t = useTranslations('grid.cells');
  const s = VERDICT_STYLES[verdict] ?? VERDICT_STYLES.neutral;
  return (
    <span className={cn('inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium', s.chip, className)}>
      <span aria-hidden className={cn('h-1.5 w-1.5 shrink-0 rounded-full', s.dot)} />
      <span className="truncate">{children ?? t(`verdict.${VERDICT_STYLES[verdict] ? verdict : 'neutral'}`)}</span>
    </span>
  );
}

/** Short, categorical answers render as the chip itself; long answers get a chip above the text. */
const CHIP_TYPES: GridColumnType[] = ['yes_no', 'classification'];

export function CellContent({ cell, type }: { cell: GridCellDTO | undefined; type: GridColumnType }) {
  const t = useTranslations('grid.cells');
  if (!cell || cell.status === 'pending') {
    return <span className="text-xs text-fg-subtle">{t('queued')}</span>;
  }
  if (cell.status === 'running') {
    return (
      <div className="w-full space-y-1.5" aria-label={t('analysing')}>
        <div className="grid-shimmer h-2.5 w-11/12 rounded" />
        <div className="grid-shimmer h-2.5 w-7/12 rounded" />
      </div>
    );
  }
  if (cell.status === 'error') {
    return (
      <span className="flex items-center gap-1.5 text-xs text-negative" title={cell.error ?? undefined}>
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        <span className="line-clamp-2">{cell.error || t('analyseError')}</span>
      </span>
    );
  }
  const value = cell.value?.trim() ?? '';
  const asChip = !!cell.verdict && value.length > 0 && (CHIP_TYPES.includes(type) || value.length <= 22);
  return (
    <div className="flex min-w-0 flex-1 items-start gap-1.5">
      <div className="min-w-0 flex-1">
        {!value ? (
          <span className="text-fg-subtle">{type === 'manual' ? '—' : t('notFound')}</span>
        ) : asChip ? (
          <VerdictChip verdict={cell.verdict!}>{value}</VerdictChip>
        ) : (
          <>
            {cell.verdict && cell.verdict !== 'neutral' && <VerdictChip verdict={cell.verdict} className="mb-1" />}
            <div className={cn('text-[13px] leading-snug text-fg', type === 'verbatim' && 'italic', cell.verdict && cell.verdict !== 'neutral' ? 'line-clamp-1' : 'line-clamp-2', (type === 'number' || type === 'currency' || type === 'date') && 'tabular-nums')}>
              {value}
            </div>
          </>
        )}
      </div>
      {cell.status === 'edited' && <Pencil className="mt-0.5 h-3 w-3 shrink-0 text-fg-subtle" aria-label={t('editedManually')} />}
    </div>
  );
}

/** Keyframes for the running-cell shimmer (scoped here so no global CSS change is needed). */
export function GridShimmerStyle() {
  return (
    <style>{`
      @keyframes edura-grid-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
      .grid-shimmer {
        background: linear-gradient(90deg, var(--surface-3) 25%, var(--accent-soft) 50%, var(--surface-3) 75%);
        background-size: 200% 100%;
        animation: edura-grid-shimmer 1.6s linear infinite;
      }
      @media (prefers-reduced-motion: reduce) { .grid-shimmer { animation: none; } }
    `}</style>
  );
}

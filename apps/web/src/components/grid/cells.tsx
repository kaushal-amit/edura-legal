'use client';
import { AlertCircle, Pencil } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { GridCellDTO, GridColumnType, Verdict } from '@edura/shared';
import { Badge, dotTones, type Tone } from '@/components/ui';
import { cn } from '@/lib/utils';

export const cellKey = (rowId: string, columnId: string) => rowId + ':' + columnId;

const VERDICT_TONE: Record<Verdict, Tone> = {
  positive: 'positive',
  caution: 'caution',
  negative: 'negative',
  neutral: 'neutral',
};

/** A verdict as a dot badge (coloured dot + neutral text). Colour carries the meaning; the text stays neutral. */
export function VerdictChip({ verdict, children, className }: { verdict: Verdict; children?: React.ReactNode; className?: string }) {
  const t = useTranslations('grid.cells');
  const known = !!VERDICT_TONE[verdict];
  return (
    <Badge variant="dot" tone={VERDICT_TONE[verdict] ?? 'neutral'} className={cn('max-w-full', className)}>
      <span className="truncate">{children ?? t(`verdict.${known ? verdict : 'neutral'}`)}</span>
    </Badge>
  );
}

/** Answers render as plain text. A non-neutral verdict adds a small coloured dot before the text (no tinted pills). */
export function CellContent({ cell, type }: { cell: GridCellDTO | undefined; type: GridColumnType }) {
  const t = useTranslations('grid.cells');
  const tv = useTranslations('grid.cells.verdict');
  if (!cell || cell.status === 'pending') {
    return <span className="text-xs text-fg-subtle">{t('queued')}</span>;
  }
  if (cell.status === 'running') {
    return (
      <div className="w-full space-y-1.5" aria-label={t('analysing')}>
        <div className="grid-shimmer h-2 w-11/12 rounded-full" />
        <div className="grid-shimmer h-2 w-7/12 rounded-full" />
      </div>
    );
  }
  if (cell.status === 'error') {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-negative" title={cell.error ?? undefined}>
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        <span className="line-clamp-2">{cell.error || t('analyseError')}</span>
      </span>
    );
  }
  const value = cell.value?.trim() ?? '';
  const verdict = cell.verdict && cell.verdict !== 'neutral' && VERDICT_TONE[cell.verdict] ? cell.verdict : null;
  return (
    <div className="flex min-w-0 flex-1 items-start gap-1.5">
      {!value ? (
        <span className="text-ui text-fg-subtle">{type === 'manual' ? '—' : t('notFound')}</span>
      ) : (
        <>
          {verdict && (
            <span
              role="img"
              aria-label={tv(verdict)}
              title={tv(verdict)}
              className={cn('mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full', dotTones[VERDICT_TONE[verdict]])}
            />
          )}
          <span
            title={value}
            className={cn(
              'line-clamp-2 min-w-0 flex-1 break-words text-ui leading-snug text-fg',
              type === 'verbatim' && 'italic text-fg-muted',
              (type === 'number' || type === 'currency' || type === 'date') && 'tabular-nums',
            )}
          >
            {value}
          </span>
        </>
      )}
      {cell.status === 'edited' && <Pencil className="mt-1 h-3 w-3 shrink-0 text-fg-subtle" aria-label={t('editedManually')} />}
    </div>
  );
}

/** Keyframes for the running-cell shimmer (scoped here so no global CSS change is needed). */
export function GridShimmerStyle() {
  return (
    <style>{`
      @keyframes edura-grid-shimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
      .grid-shimmer {
        background: linear-gradient(90deg, var(--surface-2) 25%, var(--surface-3) 50%, var(--surface-2) 75%);
        background-size: 200% 100%;
        animation: edura-grid-shimmer 1.6s linear infinite;
      }
      @media (prefers-reduced-motion: reduce) { .grid-shimmer { animation: none; } }
    `}</style>
  );
}

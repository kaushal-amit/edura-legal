'use client';
import { useEffect, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useTranslations } from 'next-intl';
import { FileText } from 'lucide-react';
import { formatChronologyDate, type ChronologyFactDTO, type ChronologyFactStatus } from '@edura/shared';
import { Checkbox } from '@/components/ui';
import { cn } from '@/lib/utils';
import { FactStatusBadge, SignificanceBadge, stripMock } from './shared';

const ROW_H = 64;
const HEAD_H = 36;
/** Column template: select, date, fact, significance, people, issues, source, status. */
const COLS = '36px 132px minmax(280px,1fr) 104px 160px 140px 150px 96px';
const MIN_W = 1100;
/** With the fact panel open on wide screens (lg+): people, issues and source are hidden so the table fits without sideways scrolling. */
const COLS_COMPACT = '36px 112px minmax(160px,1fr) 96px 96px';
const MIN_W_COMPACT = 520;

export interface FactsTableProps {
  facts: ChronologyFactDTO[];
  entityName: Map<string, string>;
  issueName: Map<string, string>;
  selectedId: string | null;
  onSelect(id: string): void;
  checked: Set<string>;
  onCheck(ids: string[], on: boolean): void;
  canEdit: boolean;
  onStatus(id: string, status: ChronologyFactStatus): void;
  /** The fact panel is open beside the table (it docks at lg and up): drop the lower-priority columns. */
  compact?: boolean;
}

/**
 * Row-virtualised fact table (same pattern as the review grid). Keyboard: ↑/↓ or j/k move, space selects
 * for bulk actions, a accepts, r rejects, p sets back to proposed.
 */
export function FactsTable({ facts, entityName, issueName, selectedId, onSelect, checked, onCheck, canEdit, onStatus, compact }: FactsTableProps) {
  const t = useTranslations('chronologies.factsTable');
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({ count: facts.length, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_H, overscan: 12 });
  const index = facts.findIndex((f) => f.id === selectedId);

  useEffect(() => {
    if (index >= 0) virtualizer.scrollToIndex(index, { align: 'auto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.altKey || e.ctrlKey || e.metaKey) return;
    const move = (d: number) => {
      if (!facts.length) return;
      const next = Math.min(facts.length - 1, Math.max(0, (index < 0 ? -1 : index) + d));
      onSelect(facts[next]!.id);
    };
    const cur = index >= 0 ? facts[index]! : null;
    switch (e.key) {
      case 'ArrowDown': case 'j': e.preventDefault(); move(1); break;
      case 'ArrowUp': case 'k': e.preventDefault(); move(-1); break;
      case 'Home': e.preventDefault(); if (facts[0]) onSelect(facts[0].id); break;
      case 'End': e.preventDefault(); if (facts.length) onSelect(facts[facts.length - 1]!.id); break;
      case ' ': if (cur) { e.preventDefault(); onCheck([cur.id], !checked.has(cur.id)); } break;
      case 'a': if (cur && canEdit) { e.preventDefault(); onStatus(cur.id, 'accepted'); } break;
      case 'r': if (cur && canEdit) { e.preventDefault(); onStatus(cur.id, 'rejected'); } break;
      case 'p': if (cur && canEdit) { e.preventDefault(); onStatus(cur.id, 'proposed'); } break;
      default:
    }
  };

  const gridCols = compact ? '[grid-template-columns:var(--facts-cols)] lg:[grid-template-columns:var(--facts-cols-compact)]' : '[grid-template-columns:var(--facts-cols)]';
  const hideCompact = compact ? 'lg:hidden' : undefined;
  const allOn = facts.length > 0 && facts.every((f) => checked.has(f.id));
  const someOn = !allOn && facts.some((f) => checked.has(f.id));

  return (
    <div
      ref={scrollRef}
      tabIndex={0}
      onKeyDown={onKey}
      role="grid"
      aria-label={t('facts')}
      aria-rowcount={facts.length + 1}
      aria-activedescendant={selectedId ? `fact-row-${selectedId}` : undefined}
      className="relative min-h-0 flex-1 overflow-auto bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--ring)]"
    >
      <div
        className={compact ? 'min-w-[var(--facts-min-w)] lg:min-w-[var(--facts-min-w-compact)]' : 'min-w-[var(--facts-min-w)]'}
        style={{ '--facts-min-w': `${MIN_W}px`, '--facts-min-w-compact': `${MIN_W_COMPACT}px`, '--facts-cols': COLS, '--facts-cols-compact': COLS_COMPACT } as React.CSSProperties}
      >
        <div role="row" className={cn('sticky top-0 z-10 grid items-center border-b border-border bg-surface-raised text-2xs font-medium uppercase tracking-[0.04em] text-fg-subtle', gridCols)} style={{ height: HEAD_H }}>
          <div role="columnheader" className="flex justify-center">
            <Checkbox
              aria-label={allOn ? t('clearSelection') : t('selectAll')}
              checked={allOn ? true : someOn ? 'indeterminate' : false}
              onCheckedChange={() => onCheck(facts.map((f) => f.id), !allOn)}
            />
          </div>
          <div role="columnheader" className="px-2">{t('colDate')}</div>
          <div role="columnheader" className="px-2">{t('colFact')}</div>
          <div role="columnheader" className="px-2">{t('colSignificance')}</div>
          <div role="columnheader" className={cn('px-2', hideCompact)}>{t('colPeople')}</div>
          <div role="columnheader" className={cn('px-2', hideCompact)}>{t('colIssues')}</div>
          <div role="columnheader" className={cn('px-2', hideCompact)}>{t('colSource')}</div>
          <div role="columnheader" className="px-2">{t('colStatus')}</div>
        </div>
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((v) => {
            const f = facts[v.index]!;
            const selected = f.id === selectedId;
            const { text, mock } = stripMock(f.description);
            const people = f.entityIds.map((id) => entityName.get(id)).filter(Boolean) as string[];
            const issues = f.issueIds.map((id) => issueName.get(id)).filter(Boolean) as string[];
            const page = f.citations[0]?.target.kind === 'file' ? f.citations[0].target.page : null;
            return (
              <div
                key={f.id}
                id={`fact-row-${f.id}`}
                role="row"
                aria-rowindex={v.index + 2}
                aria-selected={selected}
                onClick={() => onSelect(f.id)}
                className={cn(
                  gridCols,
                  'absolute left-0 grid w-full cursor-pointer items-center border-b border-border text-ui transition-colors hover:bg-surface-raised',
                  selected && 'bg-accent-soft/60 hover:bg-accent-soft/60',
                  f.status === 'rejected' && 'text-fg-subtle',
                )}
                style={{ height: ROW_H, transform: `translateY(${v.start}px)` }}
              >
                <div role="gridcell" className="flex justify-center" onClick={(e) => e.stopPropagation()}>
                  <Checkbox aria-label={t('selectFact')} checked={checked.has(f.id)} onCheckedChange={(on) => onCheck([f.id], on === true)} tabIndex={-1} />
                </div>
                <div role="gridcell" className="px-2">
                  <div className={cn('font-medium tabular-nums', f.significance === 'key' && f.status !== 'rejected' && 'text-fg')}>{formatChronologyDate(f.dateIso, f.datePrecision)}</div>
                  {f.dateText && f.dateText !== formatChronologyDate(f.dateIso, f.datePrecision) && <div className="truncate text-2xs text-fg-subtle" title={f.dateText}>“{f.dateText}”</div>}
                </div>
                <div role="gridcell" className={cn('min-w-0 px-2', f.status === 'rejected' && 'line-through')}>
                  <div className="line-clamp-2 leading-snug" title={text}>{text}</div>
                  {mock && <span className="text-2xs uppercase tracking-wide text-fg-subtle">{t("mock")}</span>}
                </div>
                <div role="gridcell" className="px-2"><SignificanceBadge value={f.significance} /></div>
                <div role="gridcell" className={cn('min-w-0 px-2 text-xs text-fg-muted', hideCompact)}><div className="line-clamp-2">{people.join(', ') || '—'}</div></div>
                <div role="gridcell" className={cn('min-w-0 px-2 text-xs text-fg-muted', hideCompact)}><div className="line-clamp-2">{issues.join(', ') || '—'}</div></div>
                <div role="gridcell" className={cn('min-w-0 px-2 text-xs text-fg-muted', hideCompact)}>
                  {f.sourceFileName ? (
                    <div className="flex items-center gap-1" title={f.sourceFileName}>
                      <FileText className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{f.sourceFileName}</span>
                      {page ? <span className="shrink-0">p.{page}</span> : null}
                      {f.citations.length > 1 && <span className="shrink-0 rounded bg-surface-2 px-1">+{f.citations.length - 1}</span>}
                    </div>
                  ) : <span className="italic">{f.origin === 'manual' ? t('manual') : t('noSource')}</span>}
                </div>
                <div role="gridcell" className="px-2"><FactStatusBadge value={f.status} /></div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

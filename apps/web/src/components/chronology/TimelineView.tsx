'use client';
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formatChronologyDate, type ChronologyEntityDTO, type ChronologyFactDTO, type ChronologyIssueDTO } from '@edura/shared';
import { EmptyState, Select } from '@/components/ui';
import { cn } from '@/lib/utils';
import { SIGNIFICANCE_META, stripMock } from './shared';

/** Vertical timeline grouped by year and month; key facts emphasised; filter by entity or issue. Rejected facts are left out. */
export function TimelineView({ facts, entities, issues, onOpen }: {
  facts: ChronologyFactDTO[]; entities: ChronologyEntityDTO[]; issues: ChronologyIssueDTO[]; onOpen(id: string): void;
}) {
  const t = useTranslations('chronologies.timeline');
  const [entityId, setEntityId] = useState('');
  const [issueId, setIssueId] = useState('');
  const [keyOnly, setKeyOnly] = useState(false);
  const groups = useMemo(() => {
    const shown = facts.filter((f) => f.status !== 'rejected' && (!entityId || f.entityIds.includes(entityId))
      && (!issueId || f.issueIds.includes(issueId)) && (!keyOnly || f.significance === 'key'));
    const years = new Map<string, Map<string, ChronologyFactDTO[]>>();
    for (const f of shown) {
      const y = f.dateIso?.slice(0, 4) ?? 'undated';
      const m = f.dateIso && f.dateIso.length >= 7 ? f.dateIso.slice(5, 7) : f.dateIso ? 'year' : '';
      const ym = years.get(y) ?? new Map<string, ChronologyFactDTO[]>();
      ym.set(m, [...(ym.get(m) ?? []), f]);
      years.set(y, ym);
    }
    return { count: shown.length, years: [...years.entries()] };
  }, [facts, entityId, issueId, keyOnly]);

  const monthName = (m: string) => (m === 'year' ? t('duringYear') : /^\d{2}$/.test(m) ? t(`months.m${Number(m)}`) : m);
  return (
    <div className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Select aria-label={t('filterEntity')} value={entityId} onChange={(e) => setEntityId(e.target.value)} className="h-9 w-full sm:w-56">
          <option value="">{t('allEntities')}</option>
          {entities.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.factCount})</option>)}
        </Select>
        <Select aria-label={t('filterIssue')} value={issueId} onChange={(e) => setIssueId(e.target.value)} className="h-9 w-full sm:w-56">
          <option value="">{t('allIssues')}</option>
          {issues.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.factCount})</option>)}
        </Select>
        <label className="flex items-center gap-2 text-sm text-fg-muted">
          <input type="checkbox" checked={keyOnly} onChange={(e) => setKeyOnly(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
          {t('keyOnly')}
        </label>
        <span className="ml-auto text-xs text-fg-muted">{t('factsCount', { count: groups.count })}</span>
      </div>
      {!groups.count ? <EmptyState title={t('emptyTitle')} description={t('emptyDescription')} /> : (
        <ol className="space-y-8">
          {groups.years.map(([year, months]) => (
            <li key={year}>
              <h3 className="sticky top-0 z-[1] mb-3 bg-bg/90 py-1 font-display text-2xl backdrop-blur">{year === 'undated' ? t('undated') : year}</h3>
              <div className="space-y-5">
                {[...months.entries()].map(([month, list]) => (
                  <section key={month || 'none'} aria-label={`${monthName(month)} ${year === 'undated' ? t('undated') : year}`}>
                    {month && <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{monthName(month)}</h4>}
                    <ol className="relative space-y-3 border-l border-border-strong pl-5">
                      {list.map((f) => {
                        const key = f.significance === 'key';
                        return (
                          <li key={f.id} className="relative">
                            <span aria-hidden className={cn('absolute -left-[27px] top-1.5 rounded-full border-2 border-bg', key ? 'h-3.5 w-3.5 bg-negative' : `h-2.5 w-2.5 ${SIGNIFICANCE_META[f.significance].dot}`, !key && '-left-[25px] top-2')} />
                            <button type="button" onClick={() => onOpen(f.id)} className={cn('w-full rounded-[var(--radius)] px-2 py-1 text-left hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]', key && 'bg-negative-soft/40')}>
                              <div className="text-xs tabular-nums text-fg-muted">
                                {formatChronologyDate(f.dateIso, f.datePrecision)}
                                {f.status === 'proposed' && <span className="ml-2 text-caution">{t('proposed')}</span>}
                              </div>
                              <div className={cn('text-sm leading-snug', key && 'font-semibold')}>{stripMock(f.description).text}</div>
                              {f.sourceFileName && <div className="mt-0.5 truncate text-[11px] text-fg-subtle">{f.sourceFileName}</div>}
                            </button>
                          </li>
                        );
                      })}
                    </ol>
                  </section>
                ))}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

'use client';
import { useMemo, useState } from 'react';
import { formatChronologyDate, type ChronologyEntityDTO, type ChronologyFactDTO, type ChronologyIssueDTO } from '@edura/shared';
import { EmptyState, Select } from '@/components/ui';
import { cn } from '@/lib/utils';
import { SIGNIFICANCE_META, stripMock } from './shared';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Vertical timeline grouped by year and month; key facts emphasised; filter by entity or issue. Rejected facts are left out. */
export function TimelineView({ facts, entities, issues, onOpen }: {
  facts: ChronologyFactDTO[]; entities: ChronologyEntityDTO[]; issues: ChronologyIssueDTO[]; onOpen(id: string): void;
}) {
  const [entityId, setEntityId] = useState('');
  const [issueId, setIssueId] = useState('');
  const [keyOnly, setKeyOnly] = useState(false);
  const groups = useMemo(() => {
    const shown = facts.filter((f) => f.status !== 'rejected' && (!entityId || f.entityIds.includes(entityId))
      && (!issueId || f.issueIds.includes(issueId)) && (!keyOnly || f.significance === 'key'));
    const years = new Map<string, Map<string, ChronologyFactDTO[]>>();
    for (const f of shown) {
      const y = f.dateIso?.slice(0, 4) ?? 'Undated';
      const m = f.dateIso && f.dateIso.length >= 7 ? MONTHS[Number(f.dateIso.slice(5, 7)) - 1]! : f.dateIso ? 'During the year' : '';
      const ym = years.get(y) ?? new Map<string, ChronologyFactDTO[]>();
      ym.set(m, [...(ym.get(m) ?? []), f]);
      years.set(y, ym);
    }
    return { count: shown.length, years: [...years.entries()] };
  }, [facts, entityId, issueId, keyOnly]);

  return (
    <div className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Select aria-label="Filter by person or entity" value={entityId} onChange={(e) => setEntityId(e.target.value)} className="h-9 w-full sm:w-56">
          <option value="">All people and entities</option>
          {entities.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.factCount})</option>)}
        </Select>
        <Select aria-label="Filter by issue" value={issueId} onChange={(e) => setIssueId(e.target.value)} className="h-9 w-full sm:w-56">
          <option value="">All issues</option>
          {issues.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.factCount})</option>)}
        </Select>
        <label className="flex items-center gap-2 text-sm text-fg-muted">
          <input type="checkbox" checked={keyOnly} onChange={(e) => setKeyOnly(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
          Key facts only
        </label>
        <span className="ml-auto text-xs text-fg-muted">{groups.count} fact{groups.count === 1 ? '' : 's'}</span>
      </div>
      {!groups.count ? <EmptyState title="Nothing on the timeline" description="No facts match these filters." /> : (
        <ol className="space-y-8">
          {groups.years.map(([year, months]) => (
            <li key={year}>
              <h3 className="sticky top-0 z-[1] mb-3 bg-bg/90 py-1 font-display text-2xl backdrop-blur">{year}</h3>
              <div className="space-y-5">
                {[...months.entries()].map(([month, list]) => (
                  <section key={month || 'none'} aria-label={`${month} ${year}`}>
                    {month && <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-subtle">{month}</h4>}
                    <ol className="relative space-y-3 border-l border-border-strong pl-5">
                      {list.map((f) => {
                        const key = f.significance === 'key';
                        return (
                          <li key={f.id} className="relative">
                            <span aria-hidden className={cn('absolute -left-[27px] top-1.5 rounded-full border-2 border-bg', key ? 'h-3.5 w-3.5 bg-negative' : `h-2.5 w-2.5 ${SIGNIFICANCE_META[f.significance].dot}`, !key && '-left-[25px] top-2')} />
                            <button type="button" onClick={() => onOpen(f.id)} className={cn('w-full rounded-[var(--radius)] px-2 py-1 text-left hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]', key && 'bg-negative-soft/40')}>
                              <div className="text-xs tabular-nums text-fg-muted">
                                {formatChronologyDate(f.dateIso, f.datePrecision)}
                                {f.status === 'proposed' && <span className="ml-2 text-caution">proposed</span>}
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

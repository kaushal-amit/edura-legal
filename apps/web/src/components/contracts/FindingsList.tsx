'use client';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Check, X } from 'lucide-react';
import type { ContractFindingDTO, ContractFindingLabel } from '@edura/shared';
import { Spinner } from '@/components/ui';
import { cn } from '@/lib/utils';
import { LABEL_META, LABEL_ORDER, SeverityTag } from './shared';

export type FindingFilter = 'all' | ContractFindingLabel;

/** Findings grouped by label (most serious first), with label filter chips. */
export function FindingsList({ findings, selectedId, onSelect, filter, onFilter }: {
  findings: ContractFindingDTO[]; selectedId: string | null; onSelect: (id: string) => void;
  filter: FindingFilter; onFilter: (f: FindingFilter) => void;
}) {
  const t = useTranslations('contracts.findingsList');
  const ts = useTranslations('contracts.shared');
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: findings.length };
    for (const l of LABEL_ORDER) c[l] = findings.filter((f) => f.label === l && !busy(f)).length;
    return c;
  }, [findings]);

  const groups = useMemo(() => {
    const pending = findings.filter(busy);
    const errored = findings.filter((f) => f.status === 'error');
    const out: { key: string; title: string; items: ContractFindingDTO[] }[] = [];
    if (pending.length && filter === 'all') out.push({ key: 'pending', title: t('inProgress'), items: pending });
    for (const l of LABEL_ORDER) {
      if (filter !== 'all' && filter !== l) continue;
      const items = findings.filter((f) => f.label === l && !busy(f) && f.status !== 'error');
      if (items.length) out.push({ key: l, title: ts(`labels.${LABEL_META[l].key}`), items });
    }
    if (errored.length && filter === 'all') out.push({ key: 'error', title: t('errors'), items: errored });
    return out;
  }, [findings, filter, t, ts]);

  const dotFor = (key: string) => (key in LABEL_META ? LABEL_META[key as ContractFindingLabel].dot : key === 'error' ? 'bg-negative' : null);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap gap-1 border-b border-border px-3 py-2.5" role="toolbar" aria-label={t('filterAria')}>
        {(['all', ...LABEL_ORDER] as FindingFilter[]).filter((f) => f === 'all' || filter === f || (counts[f] ?? 0) > 0).map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => onFilter(f)}
            className={cn('inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
              filter === f ? 'bg-surface font-medium text-fg shadow-card ring-1 ring-border-strong' : 'text-fg-muted hover:bg-surface-2 hover:text-fg')}
          >
            {f !== 'all' && <span className={cn('h-1.5 w-1.5 rounded-full', LABEL_META[f].dot)} aria-hidden />}
            {f === 'all' ? t('all') : ts(`labels.${LABEL_META[f].key}`)}
            <span className="tabular-nums text-fg-subtle">{counts[f] ?? 0}</span>
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-2 py-3">
        {!groups.length && <p className="px-2 py-8 text-center text-ui text-fg-muted">{t('noFindings')}</p>}
        {groups.map((g) => {
          const dot = dotFor(g.key);
          return (
            <div key={g.key} className="mb-4 last:mb-0">
              <div className="flex items-center gap-2 px-2.5 pb-1.5">
                {dot ? <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', dot)} aria-hidden /> : <Spinner className="h-3 w-3" />}
                <span className="eyebrow flex-1">{g.title}</span>
                <span className="text-2xs tabular-nums text-fg-subtle">{g.items.length}</span>
              </div>
              <ul className="space-y-px">
                {g.items.map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      onClick={() => onSelect(f.id)}
                      aria-current={selectedId === f.id}
                      className={cn('flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-ui transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                        selectedId === f.id ? 'bg-surface font-medium text-fg shadow-card ring-1 ring-border' : 'text-fg-muted hover:bg-surface-2 hover:text-fg')}
                    >
                      {busy(f) && <Spinner className="h-3 w-3 shrink-0" />}
                      <span className="min-w-0 flex-1 truncate" title={f.ruleTitle}>{f.ruleTitle}</span>
                      {f.status === 'accepted' && <Check className="h-3.5 w-3.5 shrink-0 text-positive" aria-label={t('accepted')} />}
                      {f.status === 'rejected' && <X className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-label={t('rejected')} />}
                      <SeverityTag severity={f.severity} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function busy(f: ContractFindingDTO) {
  return f.status === 'pending' || f.status === 'running';
}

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

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap gap-1 border-b border-border p-2" role="toolbar" aria-label={t('filterAria')}>
        {(['all', ...LABEL_ORDER] as FindingFilter[]).map((f) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => onFilter(f)}
            className={cn('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
              filter === f ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:bg-surface-2')}
          >
            {f !== 'all' && <span className={cn('h-1.5 w-1.5 rounded-full', LABEL_META[f].dot)} aria-hidden />}
            {f === 'all' ? t('all') : ts(`labels.${LABEL_META[f].key}`)}
            <span className="tabular-nums opacity-70">{counts[f] ?? 0}</span>
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {!groups.length && <p className="px-2 py-6 text-center text-sm text-fg-muted">{t('noFindings')}</p>}
        {groups.map((g) => (
          <div key={g.key} className="mb-3">
            <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{g.title} · {g.items.length}</div>
            <ul className="space-y-0.5">
              {g.items.map((f) => (
                <li key={f.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(f.id)}
                    aria-current={selectedId === f.id}
                    className={cn('flex w-full items-center gap-2 rounded-[var(--radius)] px-2 py-1.5 text-left text-[13px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                      selectedId === f.id ? 'bg-accent-soft text-fg' : 'hover:bg-surface-2')}
                  >
                    {busy(f) ? <Spinner className="h-3 w-3" />
                      : <span className={cn('h-2 w-2 shrink-0 rounded-full', f.label ? LABEL_META[f.label].dot : 'bg-negative')} aria-hidden />}
                    <span className="min-w-0 flex-1 truncate">{f.ruleTitle}</span>
                    {f.status === 'accepted' && <Check className="h-3.5 w-3.5 shrink-0 text-positive" aria-label={t('accepted')} />}
                    {f.status === 'rejected' && <X className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-label={t('rejected')} />}
                    <SeverityTag severity={f.severity} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function busy(f: ContractFindingDTO) {
  return f.status === 'pending' || f.status === 'running';
}

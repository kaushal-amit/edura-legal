'use client';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ContractHistoryDTO } from '@edura/shared';
import { EmptyState, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { LabelChip, TrendBadge } from './shared';

/** Negotiation history: each rule's label in every version, and the latest trend. */
export function HistoryTab({ contractId, onOpenFinding }: { contractId: string; onOpenFinding: (findingId: string) => void }) {
  const t = useTranslations('contracts.history');
  const q = useQuery({ queryKey: ['contract-history', contractId], queryFn: () => api.get<ContractHistoryDTO>(`/contracts/${contractId}/history`) });
  if (q.isLoading) return <div className="space-y-2 p-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>;
  if (q.isError || !q.data) return <p role="alert" className="p-6 text-sm text-negative">{t('loadError')}</p>;
  const h = q.data;
  if (!h.rows.length) {
    return <EmptyState icon={<History className="h-8 w-8" />} title={t('emptyTitle')} description={t('emptyDescription')} />;
  }
  const latest = h.versions[h.versions.length - 1]?.versionNumber;
  const summary = { improved: 0, worsened: 0 } as Record<string, number>;
  for (const r of h.rows) summary[r.trend] = (summary[r.trend] ?? 0) + 1;
  return (
    <div className="p-6">
      {h.versions.length > 1 && (
        <p className="mb-3 text-sm text-fg-muted">
          {t.rich('summary', { latest: latest!, previous: latest! - 1, improved: summary.improved ?? 0, worsened: summary.worsened ?? 0,
            good: (chunks) => <span className="text-positive">{chunks}</span>, bad: (chunks) => <span className="text-negative">{chunks}</span> })}
        </p>
      )}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-[13px]">
          <thead className="bg-surface-2 text-xs text-fg-muted">
            <tr>
              <th className="px-3 py-2 font-medium">{t('rule')}</th>
              {h.versions.map((v) => (
                <th key={v.id} className="px-3 py-2 font-medium" title={`${v.fileName}${v.note ? ` — ${v.note}` : ''}`}>
                  v{v.versionNumber}<span className="ml-1 font-normal text-fg-subtle">{new Date(v.createdAt).toLocaleDateString()}</span>
                </th>
              ))}
              <th className="px-3 py-2 font-medium">{t('trend')}</th>
            </tr>
          </thead>
          <tbody>
            {h.rows.map((r) => (
              <tr key={r.ruleKey} className="border-t border-border">
                <td className="px-3 py-2 font-medium">{r.ruleTitle}</td>
                {r.cells.map((c) => (
                  <td key={c.versionNumber} className="px-3 py-2">
                    {c.findingId && c.versionNumber === latest
                      ? <button type="button" className="rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" onClick={() => onOpenFinding(c.findingId!)}><LabelChip label={c.label} /></button>
                      : c.findingId ? <LabelChip label={c.label} /> : <span className="text-xs text-fg-subtle">—</span>}
                  </td>
                ))}
                <td className="px-3 py-2"><TrendBadge trend={r.trend} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

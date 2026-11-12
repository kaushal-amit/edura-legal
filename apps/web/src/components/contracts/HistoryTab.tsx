'use client';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ContractHistoryDTO } from '@edura/shared';
import { EmptyState, ErrorState, SkeletonRows, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { api } from '@/lib/api';
import { LabelChip, TrendBadge } from './shared';

/** Negotiation history: each rule's label in every version, and the latest trend. */
export function HistoryTab({ contractId, onOpenFinding }: { contractId: string; onOpenFinding: (findingId: string) => void }) {
  const t = useTranslations('contracts.history');
  const q = useQuery({ queryKey: ['contract-history', contractId], queryFn: () => api.get<ContractHistoryDTO>(`/contracts/${contractId}/history`) });
  if (q.isLoading) return <div className="px-4 py-6 sm:px-8"><SkeletonRows rows={6} /></div>;
  if (q.isError || !q.data) return <ErrorState description={t('loadError')} onRetry={() => void q.refetch()} />;
  const h = q.data;
  if (!h.rows.length) {
    return <EmptyState icon={<History />} title={t('emptyTitle')} description={t('emptyDescription')} />;
  }
  const latest = h.versions[h.versions.length - 1]?.versionNumber;
  const summary = { improved: 0, worsened: 0 } as Record<string, number>;
  for (const r of h.rows) summary[r.trend] = (summary[r.trend] ?? 0) + 1;
  return (
    <div className="px-4 py-6 sm:px-8">
      {h.versions.length > 1 && (
        <p className="mb-4 text-ui text-fg-muted">
          {t.rich('summary', { latest: latest!, previous: latest! - 1, improved: summary.improved ?? 0, worsened: summary.worsened ?? 0,
            good: (chunks) => <span className="text-positive">{chunks}</span>, bad: (chunks) => <span className="text-negative">{chunks}</span> })}
        </p>
      )}
      <TableContainer className="max-h-[70vh]">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('rule')}</TableHead>
              {h.versions.map((v) => (
                <TableHead key={v.id} title={`${v.fileName}${v.note ? ` — ${v.note}` : ''}`}>
                  v{v.versionNumber}<span className="ml-1.5 normal-case tracking-normal">{new Date(v.createdAt).toLocaleDateString()}</span>
                </TableHead>
              ))}
              <TableHead>{t('trend')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {h.rows.map((r) => (
              <TableRow key={r.ruleKey}>
                <TableCell truncate title={r.ruleTitle} className="font-medium">{r.ruleTitle}</TableCell>
                {r.cells.map((c) => (
                  <TableCell key={c.versionNumber}>
                    {c.findingId && c.versionNumber === latest
                      ? <button type="button" className="rounded hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" onClick={() => onOpenFinding(c.findingId!)}><LabelChip label={c.label} /></button>
                      : c.findingId ? <LabelChip label={c.label} /> : <span className="text-xs text-fg-subtle">—</span>}
                  </TableCell>
                ))}
                <TableCell><TrendBadge trend={r.trend} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </div>
  );
}

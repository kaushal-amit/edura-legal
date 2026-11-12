'use client';
import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { EvalRunDTO } from '@edura/shared';
import { EVAL_FEATURE_LABELS, evalMetricLabel } from '@edura/shared';
import { Badge, Button, Card, EmptyState, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { pct, usd } from './LineChart';
import { RunDetail } from './RunDetail';

export const ACTIVE = ['queued', 'running', 'batch_pending'];
const STATUS_TONE: Record<string, 'neutral' | 'accent' | 'positive' | 'caution' | 'negative'> = {
  queued: 'neutral', running: 'accent', batch_pending: 'caution', done: 'positive', failed: 'negative', cancelled: 'neutral',
};

/** All runs in this workspace, newest first. Active runs refresh on their own and stream progress. */
export function RunsPanel({ selectedId, onSelect }: { selectedId: string | null; onSelect: (id: string | null) => void }) {
  const t = useTranslations('quality.runs');
  const qc = useQueryClient();
  const runs = useQuery({
    queryKey: ['evals', 'runs'],
    queryFn: () => api.get<EvalRunDTO[]>('/evals/runs?limit=50'),
    refetchInterval: (q) => ((q.state.data ?? []).some((r) => ACTIVE.includes(r.status)) ? 4000 : false),
  });

  // Keep the list fresh when a selected active run changes state.
  const selectedActive = (runs.data ?? []).find((r) => r.id === selectedId && ACTIVE.includes(r.status));
  useEffect(() => {
    if (!selectedActive) return;
    const es = new EventSource(`/api/evals/runs/${selectedActive.id}/events`, { withCredentials: true });
    es.onmessage = () => {
      void qc.invalidateQueries({ queryKey: ['evals', 'runs'] });
      void qc.invalidateQueries({ queryKey: ['evals', 'run', selectedActive.id] });
    };
    return () => es.close();
  }, [selectedActive?.id, qc]); // eslint-disable-line react-hooks/exhaustive-deps

  async function cancel(id: string) {
    try {
      await api.post(`/evals/runs/${id}/cancel`);
      toast.success(t('cancelled'));
      void qc.invalidateQueries({ queryKey: ['evals'] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  if (runs.isLoading) return <Skeleton className="h-64" />;
  if (runs.isError) return <EmptyState title={t('loadError')} description={errorMessage(runs.error)} />;
  if (!runs.data?.length) {
    return <EmptyState title={t('noRuns')} description={t('noRunsDescription')} />;
  }

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <caption className="sr-only">{t('caption')}</caption>
            <thead className="bg-surface-2 text-left text-xs text-fg-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">{t('colSet')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('colMode')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('colStatus')}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t('colProgress')}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t('colHeadline')}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t('colPassRate')}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t('colCost')}</th>
                <th scope="col" className="px-3 py-2 font-medium">{t('colStarted')}</th>
                <th scope="col" className="px-3 py-2"><span className="sr-only">{t('actions')}</span></th>
              </tr>
            </thead>
            <tbody>
              {runs.data.map((r) => {
                const primary = r.totals.primaryMetric ?? null;
                const selected = r.id === selectedId;
                return (
                  <tr
                    key={r.id}
                    tabIndex={0}
                    aria-selected={selected}
                    onClick={() => onSelect(selected ? null : r.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(selected ? null : r.id); } }}
                    className={`cursor-pointer border-t border-border outline-none focus-visible:bg-surface-2 ${selected ? 'bg-surface-2' : 'hover:bg-surface-2/60'}`}
                  >
                    <td className="px-3 py-2">
                      <div className="font-medium">{r.setName}</div>
                      <div className="text-xs text-fg-subtle">{EVAL_FEATURE_LABELS[r.feature]}</div>
                    </td>
                    <td className="px-3 py-2 capitalize">{r.mode}{r.mockMode ? <span className="ml-1 text-xs text-fg-subtle">{t('mock')}</span> : null}</td>
                    <td className="px-3 py-2"><Badge tone={STATUS_TONE[r.status] ?? 'neutral'}>{r.status.replace('_', ' ')}</Badge></td>
                    <td className="px-3 py-2 text-right tabular-nums">{r.progress.done}/{r.progress.total}</td>
                    <td className="px-3 py-2 text-right tabular-nums" title={primary ? evalMetricLabel(primary) : undefined}>{pct(r.totals.primaryValue)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{pct(r.totals.metrics?.pass_rate)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{usd(r.costUsd ?? r.estimateUsd)}</td>
                    <td className="px-3 py-2 text-xs text-fg-muted">{new Date(r.createdAt).toLocaleString()}</td>
                    <td className="px-3 py-2 text-right" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      {ACTIVE.includes(r.status) && (
                        <Button size="sm" variant="outline" onClick={() => void cancel(r.id)}>{t('cancel')}</Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
      {selectedId && <RunDetail runId={selectedId} onClose={() => onSelect(null)} />}
    </div>
  );
}

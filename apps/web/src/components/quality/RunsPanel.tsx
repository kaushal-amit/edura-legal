'use client';
import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { EvalRunDTO } from '@edura/shared';
import { EVAL_FEATURE_LABELS, evalMetricLabel } from '@edura/shared';
import { Button, EmptyState, ErrorState, Skeleton, StatusDot, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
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
  if (runs.isError) return <ErrorState title={t('loadError')} description={errorMessage(runs.error)} onRetry={() => runs.refetch()} />;
  if (!runs.data?.length) {
    return <EmptyState title={t('noRuns')} description={t('noRunsDescription')} />;
  }

  return (
    <div className="space-y-4">
      <TableContainer>
          <Table className="min-w-[720px]">
            <caption className="sr-only">{t('caption')}</caption>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('colSet')}</TableHead>
                <TableHead scope="col">{t('colMode')}</TableHead>
                <TableHead scope="col">{t('colStatus')}</TableHead>
                <TableHead scope="col" numeric>{t('colProgress')}</TableHead>
                <TableHead scope="col" numeric>{t('colHeadline')}</TableHead>
                <TableHead scope="col" numeric>{t('colPassRate')}</TableHead>
                <TableHead scope="col" numeric>{t('colCost')}</TableHead>
                <TableHead scope="col">{t('colStarted')}</TableHead>
                <TableHead scope="col"><span className="sr-only">{t('actions')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.data.map((r) => {
                const primary = r.totals.primaryMetric ?? null;
                const selected = r.id === selectedId;
                return (
                  <TableRow
                    key={r.id}
                    tabIndex={0}
                    interactive
                    selected={selected}
                    aria-selected={selected}
                    onClick={() => onSelect(selected ? null : r.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(selected ? null : r.id); } }}
                  >
                    <TableCell>
                      <div className="truncate font-medium" title={r.setName}>{r.setName}</div>
                      <div className="text-xs text-fg-subtle">{EVAL_FEATURE_LABELS[r.feature]}</div>
                    </TableCell>
                    <TableCell className="capitalize">{r.mode}{r.mockMode ? <span className="ml-1 text-xs text-fg-subtle normal-case">{t('mock')}</span> : null}</TableCell>
                    <TableCell><StatusDot tone={STATUS_TONE[r.status] ?? 'neutral'} pulse={r.status === 'running'} label={r.status.replace('_', ' ')} className="capitalize" /></TableCell>
                    <TableCell numeric>{r.progress.done}/{r.progress.total}</TableCell>
                    <TableCell numeric title={primary ? evalMetricLabel(primary) : undefined}>{pct(r.totals.primaryValue)}</TableCell>
                    <TableCell numeric>{pct(r.totals.metrics?.pass_rate)}</TableCell>
                    <TableCell numeric className="text-fg-muted">{usd(r.costUsd ?? r.estimateUsd)}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-fg-muted">{new Date(r.createdAt).toLocaleString()}</TableCell>
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      {ACTIVE.includes(r.status) && (
                        <Button size="sm" variant="secondary" onClick={() => void cancel(r.id)}>{t('cancel')}</Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
      </TableContainer>
      {selectedId && <RunDetail runId={selectedId} onClose={() => onSelect(null)} />}
    </div>
  );
}

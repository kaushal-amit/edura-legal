'use client';
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { EvalDashboardDTO } from '@edura/shared';
import {
  Badge, Card, ErrorState, Notice, Select, Skeleton, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
import { SectionTitle } from '@/components/insights/metrics';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { MetricLineChart, pct, usd, useEvalLabels } from './LineChart';

const PERIODS = [30, 90, 365];

/** Runs over time per feature, the latest diff with regressions, and usage and cost for this workspace. */
export function DashboardPanel() {
  const t = useTranslations('quality.dashboard');
  const labels = useEvalLabels();
  const [days, setDays] = useState(90);
  const dash = useQuery({
    queryKey: ['evals', 'dashboard', days],
    queryFn: () => api.get<EvalDashboardDTO>(`/evals/dashboard?days=${days}`),
    placeholderData: keepPreviousData,
  });

  if (dash.isLoading) return <div className="grid gap-3 md:grid-cols-2"><Skeleton className="h-48 rounded-lg" /><Skeleton className="h-48 rounded-lg" /></div>;
  if (dash.isError) return <ErrorState title={t('loadError')} description={errorMessage(dash.error)} onRetry={() => dash.refetch()} />;
  const d = dash.data!;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-ui text-fg-muted">
          {t('intro')}
        </p>
        <label className="flex items-center gap-2 text-ui">
          <span className="text-fg-muted">{t('period')}</span>
          <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} aria-label={t('period')} className="w-44">
            {PERIODS.map((p) => <option key={p} value={p}>{p === 365 ? t('last12Months') : t('lastDays', { days: p })}</option>)}
          </Select>
        </label>
      </div>
      {d.mockMode && <Notice tone="warning">{t('mockMode')}</Notice>}

      <div className="grid gap-3 md:grid-cols-2">
        {d.features.map((f) => {
          const finished = f.runs.filter((r) => r.status === 'done');
          const last = finished[finished.length - 1];
          const before = finished[finished.length - 2];
          const delta = last && before && last.primaryValue !== null && before.primaryValue !== null ? last.primaryValue - before.primaryValue : null;
          return (
            <Card key={f.feature} className="space-y-4 p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="eyebrow">{labels.feature(f.feature, f.label)}</div>
                  {last ? (
                    <>
                      <div className="mt-2 flex items-baseline gap-2">
                        <span className="text-3xl font-medium leading-none tracking-tight tabular-nums">{pct(last.primaryValue)}</span>
                        {delta !== null && <span className={`text-xs font-medium tabular-nums ${delta < -0.005 ? 'text-negative' : 'text-positive'}`}>{delta > 0 ? '+' : ''}{t('pts', { count: Math.round(delta * 100) })}</span>}
                      </div>
                      <div className="mt-1.5 truncate text-xs text-fg-subtle">{t('latest', { metric: labels.metric(last.primaryMetric ?? '') })}</div>
                    </>
                  ) : (
                    <div className="mt-2 text-ui text-fg-subtle">{t('noFinishedRun')}</div>
                  )}
                </div>
                <Badge variant="outline">{t('runsCount', { count: finished.length })}</Badge>
              </div>
              <MetricLineChart
                ariaLabel={t('chartAria', { feature: labels.feature(f.feature) })}
                points={f.runs.map((r) => ({
                  label: new Date(r.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
                  value: r.status === 'done' ? r.primaryValue : null,
                  hint: `${r.setSlug}, ${labels.mode(r.mode)}`,
                }))}
              />
            </Card>
          );
        })}
      </div>

      <section aria-labelledby="latest-diffs">
        <SectionTitle id="latest-diffs">{t('latestDiffs')}</SectionTitle>
        {!d.latestDiffs.length ? (
          <p className="text-ui text-fg-muted">{t('noFinishedRun')}</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {d.latestDiffs.map((x) => (
              <Card key={x.runId} className="space-y-2 p-4">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium">{x.setSlug}</span>
                  {x.previousRunId ? (
                    x.regressions.length ? <Badge variant="dot" tone="negative">{t('regressionsCount', { count: x.regressions.length })}</Badge> : <Badge variant="dot" tone="positive">{t('noRegressions')}</Badge>
                  ) : <Badge variant="dot">{t('firstRun')}</Badge>}
                </div>
                {x.regressions.length > 0 && (
                  <ul className="space-y-1 text-ui">
                    {x.regressions.map((g) => (
                      <li key={g.metric} className="flex justify-between gap-2 rounded-md bg-negative-soft px-2.5 py-1.5">
                        <span>{labels.metric(g.metric)}</span>
                        <span className="tabular-nums">{t('fromTo', { from: pct(g.previous), to: pct(g.current) })}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="usage">
        <SectionTitle id="usage">{t('usageTitle')}</SectionTitle>
        <p className="-mt-1 mb-3 text-xs text-fg-subtle">
          {t('usageNote', { total: usd(d.usage.totalEstimatedCostUsd) })}
        </p>
        <div className="grid gap-4 lg:grid-cols-2">
          <UsageTable
            caption={t('byFeature')}
            head={[t('colFeature'), t('colCalls'), t('colInputTokens'), t('colOutputTokens'), t('colCost')]}
            rows={d.usage.byFeature.map((r) => [r.feature, r.calls, r.inputTokens, r.outputTokens, usd(r.estimatedCostUsd)])}
          />
          <UsageTable
            caption={t('byModel')}
            head={[t('colModel'), t('colTier'), t('colCalls'), t('colInputTokens'), t('colCost')]}
            rows={d.usage.byModel.map((r) => [r.model, r.tier ?? '—', r.calls, r.inputTokens, usd(r.estimatedCostUsd)])}
          />
        </div>
      </section>
    </div>
  );
}

function UsageTable({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  const t = useTranslations('quality.dashboard');
  return (
    <TableContainer>
      <Table className="min-w-[360px]">
        <caption className="border-b border-border bg-surface-raised px-4 py-2 text-left text-xs font-medium text-fg-muted">{caption}</caption>
        <TableHeader>
          <TableRow>{head.map((h, i) => <TableHead key={h} numeric={i > 0}>{h}</TableHead>)}</TableRow>
        </TableHeader>
        <TableBody>
          {rows.length ? rows.map((r, i) => (
            <TableRow key={i}>
              {r.map((c, j) => <TableCell key={j} numeric={j > 0} truncate={j === 0} title={j === 0 ? String(c) : undefined}>{typeof c === 'number' ? c.toLocaleString('en-US') : c}</TableCell>)}
            </TableRow>
          )) : (
            <TableRow><TableCell colSpan={head.length} className="py-4 text-center text-fg-muted">{t('noUsage')}</TableCell></TableRow>
          )}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

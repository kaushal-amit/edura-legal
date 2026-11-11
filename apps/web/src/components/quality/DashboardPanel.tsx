'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { EvalDashboardDTO, EvalFeatureValue } from '@edura/shared';
import { EVAL_FEATURE_LABELS, evalMetricLabel } from '@edura/shared';
import { Badge, Card, EmptyState, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { MetricLineChart, pct, usd } from './LineChart';

const PERIODS = [
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
  { days: 365, label: 'Last 12 months' },
];

/** Runs over time per feature, the latest diff with regressions, and usage and cost for this workspace. */
export function DashboardPanel() {
  const [days, setDays] = useState(90);
  const dash = useQuery({
    queryKey: ['evals', 'dashboard', days],
    queryFn: () => api.get<EvalDashboardDTO>(`/evals/dashboard?days=${days}`),
  });

  if (dash.isLoading) return <Skeleton className="h-96" />;
  if (dash.isError) return <EmptyState title="Could not load the dashboard" description={errorMessage(dash.error)} />;
  const d = dash.data!;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-fg-muted">
          Headline metric per feature, one point per finished run. Regressions are metrics that fell against the previous run of the same set.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-fg-muted">Period</span>
          <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period" className="w-44">
            {PERIODS.map((p) => <option key={p.days} value={p.days}>{p.label}</option>)}
          </Select>
        </label>
      </div>
      {d.mockMode && (
        <p className="rounded-md border border-border bg-caution-soft p-3 text-sm text-caution">
          Mock mode: runs use the deterministic model, so scores show the pipeline working rather than model quality. No model cost is charged.
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {d.features.map((f) => {
          const finished = f.runs.filter((r) => r.status === 'done');
          const last = finished[finished.length - 1];
          const before = finished[finished.length - 2];
          const delta = last && before && last.primaryValue !== null && before.primaryValue !== null ? last.primaryValue - before.primaryValue : null;
          return (
            <Card key={f.feature} className="space-y-3 p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="font-display text-lg">{EVAL_FEATURE_LABELS[f.feature as EvalFeatureValue] ?? f.label}</div>
                  <div className="text-xs text-fg-muted">
                    {last ? <>Latest {evalMetricLabel(last.primaryMetric ?? '')}: <span className="tabular-nums text-fg">{pct(last.primaryValue)}</span>{delta !== null && <span className={`ml-2 tabular-nums ${delta < -0.005 ? 'text-negative' : 'text-positive'}`}>{delta > 0 ? '+' : ''}{Math.round(delta * 100)} pts</span>}</> : 'No finished run in this period'}
                  </div>
                </div>
                <Badge>{finished.length} runs</Badge>
              </div>
              <MetricLineChart
                ariaLabel={`${EVAL_FEATURE_LABELS[f.feature as EvalFeatureValue] ?? f.feature} headline metric over runs`}
                points={f.runs.map((r) => ({
                  label: new Date(r.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
                  value: r.status === 'done' ? r.primaryValue : null,
                  hint: `${r.setSlug}, ${r.mode}`,
                }))}
              />
            </Card>
          );
        })}
      </div>

      <section aria-labelledby="latest-diffs" className="space-y-3">
        <h2 id="latest-diffs" className="font-display text-xl">Latest run against the previous one</h2>
        {!d.latestDiffs.length ? (
          <p className="text-sm text-fg-muted">No finished run in this period.</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {d.latestDiffs.map((x) => (
              <Card key={x.runId} className="space-y-2 p-4">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium">{x.setSlug}</span>
                  {x.previousRunId ? (
                    x.regressions.length ? <Badge tone="negative">{x.regressions.length} regression{x.regressions.length === 1 ? '' : 's'}</Badge> : <Badge tone="positive">No regressions</Badge>
                  ) : <Badge>First run</Badge>}
                </div>
                {x.regressions.length > 0 && (
                  <ul className="space-y-1 text-sm">
                    {x.regressions.map((g) => (
                      <li key={g.metric} className="flex justify-between gap-2 rounded bg-negative-soft px-2 py-1">
                        <span>{evalMetricLabel(g.metric)}</span>
                        <span className="tabular-nums">{pct(g.previous)} to {pct(g.current)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="usage" className="space-y-3">
        <h2 id="usage" className="font-display text-xl">Model usage and cost</h2>
        <p className="text-xs text-fg-muted">
          From usage events for this workspace, at list prices. Total {usd(d.usage.totalEstimatedCostUsd)}. Batch judging is shown at list price here; the run cost uses the 50% batch rate.
        </p>
        <div className="grid gap-4 lg:grid-cols-2">
          <UsageTable
            caption="By feature"
            head={['Feature', 'Calls', 'Input tokens', 'Output tokens', 'Cost']}
            rows={d.usage.byFeature.map((r) => [r.feature, r.calls, r.inputTokens, r.outputTokens, usd(r.estimatedCostUsd)])}
          />
          <UsageTable
            caption="By model"
            head={['Model', 'Tier', 'Calls', 'Input tokens', 'Cost']}
            rows={d.usage.byModel.map((r) => [r.model, r.tier ?? '—', r.calls, r.inputTokens, usd(r.estimatedCostUsd)])}
          />
        </div>
      </section>
    </div>
  );
}

function UsageTable({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[360px] text-sm">
          <caption className="px-4 py-2 text-left text-xs font-medium text-fg-muted">{caption}</caption>
          <thead className="bg-surface-2 text-left text-xs text-fg-muted">
            <tr>{head.map((h, i) => <th key={h} scope="col" className={`px-3 py-2 font-medium ${i > 0 ? 'text-right' : ''}`}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.length ? rows.map((r, i) => (
              <tr key={i} className="border-t border-border">
                {r.map((c, j) => <td key={j} className={`px-3 py-2 tabular-nums ${j > 0 ? 'text-right' : ''}`}>{typeof c === 'number' ? c.toLocaleString('en-US') : c}</td>)}
              </tr>
            )) : (
              <tr><td colSpan={head.length} className="px-3 py-4 text-center text-fg-muted">No usage in this period.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { EvalResultDTO, EvalRunDetailDTO } from '@edura/shared';
import { evalMetricLabel } from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { pct, usd } from './LineChart';
import { ACTIVE } from './RunsPanel';

/** One run: headline metrics, the diff against the previous run, and each case with a drill-down. */
export function RunDetail({ runId, onClose }: { runId: string; onClose: () => void }) {
  const t = useTranslations('quality.runDetail');
  const [caseOpen, setCaseOpen] = useState<EvalResultDTO | null>(null);
  const run = useQuery({
    queryKey: ['evals', 'run', runId],
    queryFn: () => api.get<EvalRunDetailDTO>(`/evals/runs/${runId}`),
    refetchInterval: (q) => (q.state.data && ACTIVE.includes(q.state.data.status) ? 4000 : false),
  });
  const prevId = run.data?.totals.previousRunId ?? null;
  const prev = useQuery({
    queryKey: ['evals', 'run', prevId],
    queryFn: () => api.get<EvalRunDetailDTO>(`/evals/runs/${prevId}`),
    enabled: !!prevId,
  });

  if (run.isLoading) return <Skeleton className="h-72" />;
  if (run.isError) return <EmptyState title={t('loadError')} description={errorMessage(run.error)} />;
  const r = run.data!;
  const regressions = new Map((r.totals.regressions ?? []).map((x) => [x.metric, x]));
  const metricNames = Object.keys(r.totals.metrics ?? {}).sort((a, b) => (a === 'pass_rate' ? -1 : b === 'pass_rate' ? 1 : a.localeCompare(b)));
  const prevMetrics = prev.data?.totals.metrics ?? {};

  return (
    <section aria-labelledby="run-detail-title" className="space-y-4">
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="run-detail-title" className="font-display text-xl">{r.setName}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-muted">
              <Badge tone={r.status === 'done' ? 'positive' : r.status === 'failed' ? 'negative' : 'accent'}>{r.status.replace('_', ' ')}</Badge>
              <span className="capitalize">{t('modeLabel', { mode: r.mode })}</span>
              {r.mockMode && <span>· {t('mockModel')}</span>}
              <span>· {t('casesProgress', { done: r.progress.done, total: r.progress.total })}</span>
              <span>· {t('estimate', { value: usd(r.estimateUsd) })}</span>
              <span>· {t('cost', { value: usd(r.costUsd) })}</span>
              {r.totals.judgeCached !== undefined && <span>· {t('judgementsCached', { count: r.totals.judgeCached })}</span>}
            </div>
            {r.error && <p role="alert" className="mt-2 text-sm text-negative">{r.error}</p>}
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>{t('close')}</Button>
        </div>

        {r.status === 'done' && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label={evalMetricLabel(r.totals.primaryMetric ?? '')} value={pct(r.totals.primaryValue)} />
              <Stat label={t('passRate')} value={t('passedOf', { passed: r.totals.passed ?? 0, cases: r.totals.cases ?? 0 })} />
              <Stat label={t('regressions')} value={String(r.totals.regressions?.length ?? 0)} tone={(r.totals.regressions?.length ?? 0) > 0 ? 'negative' : undefined} />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[480px] text-sm">
                <caption className="mb-2 text-left text-xs text-fg-muted">
                  {prevId ? t('metricsCompared') : t('metricsNoPrevious')}
                </caption>
                <thead className="text-left text-xs text-fg-muted">
                  <tr>
                    <th scope="col" className="py-1 pr-3 font-medium">{t('colMetric')}</th>
                    <th scope="col" className="py-1 pr-3 text-right font-medium">{t('colThisRun')}</th>
                    <th scope="col" className="py-1 pr-3 text-right font-medium">{t('colPrevious')}</th>
                    <th scope="col" className="py-1 text-right font-medium">{t('colChange')}</th>
                  </tr>
                </thead>
                <tbody>
                  {metricNames.map((m) => {
                    const cur = r.totals.metrics?.[m];
                    const before = prevMetrics[m];
                    const delta = typeof before === 'number' && typeof cur === 'number' ? cur - before : null;
                    const reg = regressions.get(m);
                    return (
                      <tr key={m} className={`border-t border-border ${reg ? 'bg-negative-soft' : ''}`}>
                        <th scope="row" className="py-1.5 pr-3 text-left font-normal">
                          {evalMetricLabel(m)}
                          {reg && <Badge tone="negative" className="ml-2">{t('regression')}</Badge>}
                        </th>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{pct(cur)}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums text-fg-muted">{pct(before)}</td>
                        <td className={`py-1.5 text-right tabular-nums ${reg ? 'text-negative' : delta && delta > 0 ? 'text-positive' : 'text-fg-muted'}`}>
                          {delta === null ? '—' : `${delta > 0 ? '+' : ''}${t('pts', { count: Math.round(delta * 100) })}`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-border px-4 py-3 text-sm font-medium">{t('cases')}</div>
        {!r.results.length ? (
          <div className="px-4 py-6 text-sm text-fg-muted">{t('noCases')}</div>
        ) : (
          <ul className="divide-y divide-border">
            {r.results.map((res) => (
              <li key={res.id}>
                <button
                  type="button"
                  onClick={() => setCaseOpen(res)}
                  className="flex w-full flex-wrap items-center justify-between gap-3 px-4 py-3 text-left hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs text-fg-subtle">{t('caseN', { n: res.ordinal + 1 })}</span>
                    <span className="line-clamp-2 text-sm">{caseTitle(res.input, t)}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2 text-xs">
                    {res.error ? <Badge tone="negative">{t('error')}</Badge> : res.passed ? <Badge tone="positive">{t('pass')}</Badge> : <Badge tone="caution">{t('needsWork')}</Badge>}
                    <span className="tabular-nums text-fg-muted">{primaryText(res)}</span>
                    <span className="tabular-nums text-fg-subtle">{usd(res.costUsd)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <CaseDialog result={caseOpen} onOpenChange={(o) => { if (!o) setCaseOpen(null); }} />
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'negative' }) {
  return (
    <div className="rounded-md border border-border bg-surface-2 p-3">
      <div className="text-xs text-fg-muted">{label}</div>
      <div className={`font-display text-2xl tabular-nums ${tone === 'negative' ? 'text-negative' : ''}`}>{value}</div>
    </div>
  );
}

function caseTitle(input: Record<string, unknown>, t: (key: string, values?: Record<string, string>) => string): string {
  if (typeof input.question === 'string') return input.question;
  if (typeof input.document === 'string') return t('documentNamed', { name: input.document });
  return t('case');
}

function primaryText(res: EvalResultDTO): string {
  const name = typeof res.scores.primary === 'string' ? res.scores.primary : null;
  if (!name) return '';
  const v = res.scores[name];
  return `${evalMetricLabel(name)} ${typeof v === 'number' ? pct(v) : '—'}`;
}

function CaseDialog({ result, onOpenChange }: { result: EvalResultDTO | null; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations('quality.runDetail');
  const rubric = (result?.judge.criteria ?? []) as { id: string; level: number; rationale: string }[];
  return (
    <Dialog open={!!result} onOpenChange={onOpenChange}>
      <DialogContent title={result ? t('caseN', { n: result.ordinal + 1 }) : t('case')} description={result ? caseTitle(result.input, t) : undefined} className="max-w-[720px]">
        {result && (
          <div className="space-y-4 text-sm">
            {result.error && <p role="alert" className="text-negative">{result.error}</p>}
            <section aria-label={t('output')} className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-fg-subtle">{t('output')}</h3>
              {typeof result.output.answer === 'string' ? (
                <p className="whitespace-pre-wrap rounded-md bg-surface-2 p-3">{result.output.answer as string}</p>
              ) : (
                <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-surface-2 p-3 text-xs">{JSON.stringify(result.output, null, 2)}</pre>
              )}
            </section>
            <section aria-label={t('expected')} className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-fg-subtle">{t('expected')}</h3>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-surface-2 p-3 text-xs">{JSON.stringify(result.expected, null, 2)}</pre>
            </section>
            <section aria-label={t('scores')} className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-fg-subtle">{t('scores')}</h3>
              <ul className="grid gap-1 text-xs sm:grid-cols-2">
                {Object.entries(result.scores).filter(([k, v]) => k !== 'rubric' && k !== 'hardFailures' && k !== 'primary' && typeof v === 'number').map(([k, v]) => (
                  <li key={k} className="flex justify-between gap-2"><span>{evalMetricLabel(k)}</span><span className="tabular-nums">{pct(v as number)}</span></li>
                ))}
              </ul>
              {Array.isArray(result.scores.hardFailures) && (result.scores.hardFailures as string[]).length > 0 && (
                <p className="text-xs text-negative">{t('hardChecksFailed', { list: (result.scores.hardFailures as string[]).join('; ') })}</p>
              )}
            </section>
            <section aria-label={t('judge')} className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-fg-subtle">
                {t('judge')}{result.judge.cached ? ` ${t('cachedParen')}` : ''}{result.judge.pending ? ` ${t('waitingBatchParen')}` : ''}
              </h3>
              {rubric.length ? (
                <ul className="space-y-2">
                  {rubric.map((c) => (
                    <li key={c.id}><span className="font-medium">{evalMetricLabel(`rubric_${c.id}`).replace('Rubric: ', '')}{t('levelOf', { level: c.level })}</span> <span className="text-fg-muted">{c.rationale}</span></li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-fg-muted">{result.judge.error ?? t('noJudgement')}</p>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

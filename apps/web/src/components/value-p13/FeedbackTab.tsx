'use client';
// Phase 13 — V: Insights → Feedback. Thumbs-up rate by feature, the reasons people give, and the latest thumbs-down
// items with links; an admin can turn one into an evaluation case (workspace "From feedback" sets in Quality).
import Link from 'next/link';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, FlaskConical } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { FeedbackEvalCaseDTO, FeedbackInsightsDTO } from '@edura/shared';
import {
  Badge, Button, Card, EmptyState, ErrorState, Skeleton, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
import { MetricCard, SectionTitle } from '@/components/insights/metrics';
import { WhenVisible } from '@/components/common/WhenVisible';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { appLocale } from '@/lib/utils';

const pct = (n: number | null) => (n === null ? '—' : `${Math.round(n * 100)}%`);
const feedbackKey = (days: number) => ['insights', 'feedback', days] as const;

export function FeedbackTab({ days }: { days: number }) {
  const t = useTranslations('valueP13.feedbackInsights');
  const tf = useTranslations('valueP13.feedbackFeatures');
  const tr = useTranslations('valueP13.feedback.reasons');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: feedbackKey(days), queryFn: () => api.get<FeedbackInsightsDTO>(`/insights/feedback?days=${days}`), placeholderData: keepPreviousData });
  const toEval = useMutation({
    mutationFn: (id: string) => api.post<FeedbackEvalCaseDTO>(`/insights/feedback/${id}/eval-case`),
    onSuccess: (r) => {
      toast.success(r.existing ? t('caseExists', { set: r.evalSetName }) : t('caseCreated', { set: r.evalSetName }));
      void qc.invalidateQueries({ queryKey: ['insights', 'feedback'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isError) return <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data) return <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[104px] rounded-lg" />)}</div>;
  const f = q.data;

  return (
    <div className="flex flex-col gap-8">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <MetricCard label={t('score')} value={pct(f.score)} hint={t('scoreHint')} />
        <MetricCard label={t('total')} value={f.total.toLocaleString(appLocale())} hint={t('dayWindow', { days: f.days })} />
        <MetricCard label={t('up')} value={f.up.toLocaleString(appLocale())} />
        <MetricCard label={t('down')} value={f.down.toLocaleString(appLocale())} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="min-w-0">
          <SectionTitle>{t('byFeature')}</SectionTitle>
          <TableContainer>
            <Table className="min-w-[360px]">
              <TableHeader><TableRow><TableHead>{t('colFeature')}</TableHead><TableHead numeric>{t('up')}</TableHead><TableHead numeric>{t('down')}</TableHead><TableHead numeric>{t('score')}</TableHead></TableRow></TableHeader>
              <TableBody>
                {f.byFeature.map((x) => (
                  <TableRow key={x.feature}>
                    <TableCell>{tf(x.feature)}</TableCell><TableCell numeric>{x.up}</TableCell><TableCell numeric>{x.down}</TableCell><TableCell numeric>{pct(x.score)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </section>
        <section className="min-w-0">
          <SectionTitle>{t('reasons')}</SectionTitle>
          <Card className="p-4">
            <ul className="flex flex-col gap-2.5">
              {f.byReason.map((r) => {
                const max = Math.max(1, ...f.byReason.map((x) => x.count));
                return (
                  <li key={r.reason} className="text-ui">
                    <div className="flex items-center justify-between gap-2"><span>{tr(r.reason)}</span><span className="tabular-nums text-fg-muted">{r.count}</span></div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden><div className="h-full rounded-full bg-negative" style={{ width: `${(r.count / max) * 100}%` }} /></div>
                  </li>
                );
              })}
            </ul>
          </Card>
        </section>
      </div>

      <WhenVisible minHeight={320}>
        <section>
          <SectionTitle>{t('recentNegative')}</SectionTitle>
          {f.recentNegative.length === 0 ? <Card><EmptyState compact title={t('noNegative')} /></Card> : (
            <TableContainer>
              <Table className="min-w-[760px]">
                <TableHeader>
                  <TableRow><TableHead>{t('colItem')}</TableHead><TableHead>{t('colReasons')}</TableHead><TableHead>{t('colComment')}</TableHead><TableHead>{t('colWho')}</TableHead><TableHead numeric>{t('colAction')}</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {f.recentNegative.map((x) => (
                    <TableRow key={x.id}>
                      <TableCell>
                        <div className="flex items-center gap-1.5 font-medium">
                          {x.link ? <Link href={x.link} className="inline-flex items-center gap-1 hover:underline">{tf(x.feature)}<ExternalLink className="h-3 w-3" aria-hidden /></Link> : tf(x.feature)}
                        </div>
                        <div className="text-2xs text-fg-subtle">{new Date(x.createdAt).toLocaleDateString(appLocale())}{x.model ? ` · ${x.model}` : ''}</div>
                      </TableCell>
                      <TableCell><div className="flex flex-wrap gap-1">{x.reasons.length ? x.reasons.map((r) => <Badge key={r} variant="outline">{tr(r)}</Badge>) : <span className="text-fg-subtle">—</span>}</div></TableCell>
                      <TableCell className="max-w-[280px]"><p className="line-clamp-2 text-ui text-fg-muted" title={x.comment}>{x.comment || '—'}</p></TableCell>
                      <TableCell truncate className="text-fg-muted">{x.user?.name ?? '—'}</TableCell>
                      <TableCell numeric>
                        {x.evalCaseId
                          ? <Link href="/quality" className="text-xs text-accent hover:underline">{t('inEvalSet')}</Link>
                          : (
                            <Button variant="secondary" size="sm" loading={toEval.isPending && toEval.variables === x.id} onClick={() => toEval.mutate(x.id)}>
                              <FlaskConical className="h-3.5 w-3.5" />{t('makeCase')}
                            </Button>
                          )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          <p className="mt-2 text-xs text-fg-subtle">{t('exportHint')}</p>
        </section>
      </WhenVisible>
    </div>
  );
}

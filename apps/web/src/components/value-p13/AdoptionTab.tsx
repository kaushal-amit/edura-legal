'use client';
// Phase 13 — V: Insights → Adoption. Reads the daily rollup: activation funnel, active users, seat utilisation,
// feature breadth, weekly cohort retention and quality rates. Everything below the first row mounts near the viewport.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { AdoptionDTO, AdoptionFunnelStepDTO } from '@edura/shared';
import {
  Button, Card, EmptyState, ErrorState, Notice, Skeleton, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
import { MetricCard, SectionTitle } from '@/components/insights/metrics';
import { LazySeriesChart } from '@/components/insights/LazySeriesChart';
import { WhenVisible } from '@/components/common/WhenVisible';
import { IntakeSlaPanel } from './IntakeSlaPanel';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { appLocale, cn } from '@/lib/utils';

const pct = (n: number | null) => (n === null ? '—' : `${Math.round(n * 100)}%`);
const adoptionKey = (days: number) => ['insights', 'adoption', days] as const;

export function AdoptionTab({ days }: { days: number }) {
  const t = useTranslations('valueP13.adoption');
  const tf = useTranslations('valueP13.funnel');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: adoptionKey(days), queryFn: () => api.get<AdoptionDTO>(`/insights/adoption?days=${days}`), placeholderData: keepPreviousData });
  const refresh = useMutation({
    mutationFn: () => api.post<AdoptionDTO>(`/insights/adoption/refresh?days=${days}`),
    onSuccess: (d) => { qc.setQueryData(adoptionKey(days), d); toast.success(t('refreshed')); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isError) return <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data) {
    return <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-[104px] rounded-lg" />)}</div>;
  }
  const a = q.data;
  const stepLabel = (s: string) => (s === 'activation.complete' ? tf('checklist_complete') : s.startsWith('activation.') ? s.replace(/^activation\.(step\.)?/, '').replace(/[_-]/g, ' ') : tf(s as 'joined'));

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-fg-subtle">
          {a.lastRollupAt ? t('lastRollup', { time: new Date(a.lastRollupAt).toLocaleString(appLocale()) }) : t('neverRolledUp')}
        </p>
        <Button variant="secondary" size="sm" loading={refresh.isPending} onClick={() => refresh.mutate()}>
          {!refresh.isPending && <RefreshCw className="h-4 w-4" />}{t('refresh')}
        </Button>
      </div>
      {!a.lastRollupAt && <Notice tone="info">{t('neverRolledUpHint')}</Notice>}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        <MetricCard label={t('wau')} value={a.wau.toLocaleString(appLocale())} hint={t('mauHint', { mau: a.mau })} />
        <MetricCard
          label={t('seatUtilisation')} value={pct(a.seats.utilisation)}
          hint={a.seats.paid === null ? t('seatsNotCounted', { active: a.seats.active, members: a.seats.members }) : t('seatsHint', { active: a.seats.active, paid: a.seats.paid })}
        />
        <MetricCard label={t('breadth')} value={a.breadth.average.toLocaleString(appLocale(), { maximumFractionDigits: 1 })} hint={t('breadthHint')} />
        <MetricCard label={t('citationRate')} value={pct(a.citations.rate)} hint={t('citationHint', { verified: a.citations.verified, total: a.citations.total })} />
        <MetricCard label={t('feedbackScore')} value={pct(a.feedback.score)} hint={t('feedbackHint', { up: a.feedback.up, down: a.feedback.down })} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="p-5">
          <SectionTitle>{t('activeTitle')}</SectionTitle>
          <div className="h-56 w-full" role="img" aria-label={t('activeAria')}>
            {a.active.length
              ? <LazySeriesChart kind="area" rows={a.active.map((d) => ({ day: d.day, all: d.wau }))} fmt={(n) => n.toLocaleString(appLocale())} areaName={t('wau')} gradientId="adoptionWau" />
              : <EmptyState compact title={t('noData')} />}
          </div>
        </Card>
        <FunnelTable title={t('funnelTitle')} steps={a.funnel} label={stepLabel} />
      </div>

      <WhenVisible minHeight={360}>
        <div className="flex flex-col gap-8">
          {a.checklist.length > 0 && <FunnelTable title={t('checklistTitle')} steps={a.checklist} label={stepLabel} />}
          <CohortTable cohorts={a.cohorts} />
          <IntakeSlaPanel intake={a.intake} />
          <div className="grid gap-6 xl:grid-cols-2">
            <BreadthTables a={a} />
            <section>
              <SectionTitle>{t('qualityTitle')}</SectionTitle>
              <div className="grid grid-cols-2 gap-3">
                <MetricCard label={t('intakeSla')} value={pct(a.intakeSla.rate)} hint={t('intakeSlaHint', { met: a.intakeSla.met, due: a.intakeSla.due })} />
                <MetricCard label={t('playbookAcceptance')} value={pct(a.playbook.rate)} hint={t('playbookHint', { accepted: a.playbook.accepted, rejected: a.playbook.rejected })} />
                <MetricCard label={t('citationRate')} value={pct(a.citations.rate)} hint={t('citationHint', { verified: a.citations.verified, total: a.citations.total })} />
                <MetricCard label={t('feedbackScore')} value={pct(a.feedback.score)} hint={t('feedbackHint', { up: a.feedback.up, down: a.feedback.down })} />
              </div>
            </section>
          </div>
        </div>
      </WhenVisible>
    </div>
  );
}

function FunnelTable({ title, steps, label }: { title: string; steps: AdoptionFunnelStepDTO[]; label: (s: string) => string }) {
  const t = useTranslations('valueP13.adoption');
  return (
    <section className="min-w-0">
      <SectionTitle>{title}</SectionTitle>
      <TableContainer>
        <Table className="min-w-[360px]">
          <TableHeader>
            <TableRow><TableHead>{t('colStep')}</TableHead><TableHead numeric>{t('colPeople')}</TableHead><TableHead numeric>{t('colRate')}</TableHead><TableHead numeric>{t('colMedian')}</TableHead></TableRow>
          </TableHeader>
          <TableBody>
            {steps.map((s) => (
              <TableRow key={s.step}>
                <TableCell>
                  <div className="font-medium first-letter:uppercase">{label(s.step)}</div>
                  <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-2" aria-hidden>
                    <div className="h-full rounded-full bg-accent" style={{ width: `${Math.round((s.rate ?? 0) * 100)}%` }} />
                  </div>
                </TableCell>
                <TableCell numeric>{s.users}</TableCell>
                <TableCell numeric>{pct(s.rate)}</TableCell>
                <TableCell numeric className="text-fg-muted">{s.medianHours === null ? '—' : t('hours', { hours: s.medianHours.toLocaleString(appLocale(), { maximumFractionDigits: 1 }) })}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </section>
  );
}

function CohortTable({ cohorts }: { cohorts: AdoptionDTO['cohorts'] }) {
  const t = useTranslations('valueP13.adoption');
  const any = cohorts.some((c) => c.size > 0);
  return (
    <section>
      <SectionTitle>{t('cohortsTitle')}</SectionTitle>
      <p className="-mt-1 mb-3 text-xs text-fg-subtle">{t('cohortsIntro')}</p>
      {!any ? <Card><EmptyState compact title={t('noData')} /></Card> : (
        <TableContainer>
          <Table className="min-w-[680px]">
            <TableHeader>
              <TableRow>
                <TableHead>{t('colCohort')}</TableHead><TableHead numeric>{t('colSize')}</TableHead>
                {cohorts[0]!.retention.map((_, k) => <TableHead key={k} numeric>{t('week', { n: k })}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {cohorts.map((c) => (
                <TableRow key={c.week}>
                  <TableCell className="whitespace-nowrap">{new Date(`${c.week}T00:00:00`).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' })}</TableCell>
                  <TableCell numeric>{c.size}</TableCell>
                  {c.retention.map((r, k) => (
                    <TableCell key={k} numeric className={cn('tabular-nums', r === null ? 'text-fg-subtle' : '')}
                      style={r !== null && c.size ? { background: `color-mix(in srgb, var(--accent) ${Math.round(r * 45)}%, transparent)` } : undefined}>
                      {c.size ? pct(r) : ''}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </section>
  );
}

function BreadthTables({ a }: { a: AdoptionDTO }) {
  const t = useTranslations('valueP13.adoption');
  const tb = useTranslations('valueP13.breadthFeatures');
  const known = new Set(['assist', 'grid', 'workflow', 'agent', 'contract', 'matter', 'watch', 'vault', 'research', 'chronology', 'intake', 'documents', 'citecheck', 'translate', 'scan', 'ask_legal']);
  return (
    <section className="min-w-0">
      <SectionTitle>{t('breadthTitle')}</SectionTitle>
      <div className="grid gap-4 sm:grid-cols-2">
        <TableContainer>
          <Table>
            <TableHeader><TableRow><TableHead>{t('colFeatures')}</TableHead><TableHead numeric>{t('colPeople')}</TableHead></TableRow></TableHeader>
            <TableBody>
              {a.breadth.distribution.map((d) => <TableRow key={d.features}><TableCell>{d.features}</TableCell><TableCell numeric>{d.users}</TableCell></TableRow>)}
            </TableBody>
          </Table>
        </TableContainer>
        <TableContainer>
          <Table>
            <TableHeader><TableRow><TableHead>{t('colFeature')}</TableHead><TableHead numeric>{t('colPeople')}</TableHead></TableRow></TableHeader>
            <TableBody>
              {a.breadth.byFeature.length === 0 && <TableRow><TableCell colSpan={2} className="text-fg-subtle">{t('noData')}</TableCell></TableRow>}
              {a.breadth.byFeature.map((f) => (
                <TableRow key={f.feature}><TableCell>{known.has(f.feature) ? tb(f.feature as 'assist') : f.feature}</TableCell><TableCell numeric>{f.users}</TableCell></TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </div>
    </section>
  );
}

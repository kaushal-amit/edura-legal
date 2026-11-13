'use client';
// Phase 13 — V: Insights → Value. Hours saved and cost avoided from the workspace's per-activity assumptions, compared
// with the previous period, by activity, practice area and matter; exported as a GC-to-CFO report (.docx / .pptx).
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download, FileText, Info, Presentation } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ValueBreakdownRowDTO, ValueReportDTO } from '@edura/shared';
import {
  Button, Card, EmptyState, ErrorState, Menu, MenuContent, MenuItem, MenuTrigger, Notice, Skeleton, Table, TableBody, TableCell,
  TableContainer, TableHead, TableHeader, TableRow, Tooltip,
} from '@/components/ui';
import { MetricCard, SectionTitle } from '@/components/insights/metrics';
import { LazySeriesChart } from '@/components/insights/LazySeriesChart';
import { money } from '@/components/insights/chart';
import { useExportPolicy } from '@/components/p11/ExportPolicyCard';
import { WhenVisible } from '@/components/common/WhenVisible';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { appLocale } from '@/lib/utils';
import { IntakeSlaPanel } from './IntakeSlaPanel';
import { ValueAssumptionsForm } from './ValueAssumptionsForm';

export const valueReportQuery = (days: number) => ({
  queryKey: ['insights', 'value', 'report', days] as const,
  queryFn: () => api.get<ValueReportDTO>(`/insights/value/report?days=${days}`),
});

const hours = (n: number) => `${n.toLocaleString(appLocale(), { maximumFractionDigits: 1 })} h`;
const pct = (n: number | null) => (n === null ? '—' : `${Math.round(n * 100)}%`);
const delta = (n: number | null) => (n === null ? undefined : `${n >= 0 ? '+' : ''}${Math.round(n * 100)}%`);
const tone = (n: number | null) => (n === null ? undefined : n >= 0 ? 'positive' as const : 'negative' as const);

export function ValueExportMenu({ days }: { days: number }) {
  const t = useTranslations('valueP13.value');
  const policy = useExportPolicy();
  const allowed = policy.data?.canExport ?? false;
  const href = (format: 'docx' | 'pptx') => api.url(`/insights/value/export?format=${format}&days=${days}`);
  const button = <Button variant="secondary" size="sm" disabled={!allowed}><Download className="h-4 w-4" />{t('export')}</Button>;
  if (!allowed) return <Tooltip content={t('exportNotAllowed')}><span className="inline-flex">{button}</span></Tooltip>;
  return (
    <Menu>
      <MenuTrigger asChild>{button}</MenuTrigger>
      <MenuContent align="end">
        <MenuItem asChild><a href={href('docx')} download><FileText className="h-4 w-4" />{t('exportDocx')}</a></MenuItem>
        <MenuItem asChild><a href={href('pptx')} download><Presentation className="h-4 w-4" />{t('exportPptx')}</a></MenuItem>
      </MenuContent>
    </Menu>
  );
}

export function ValueTab({ days }: { days: number }) {
  const t = useTranslations('valueP13.value');
  const ta = useTranslations('valueP13.activities');
  const q = useQuery({ ...valueReportQuery(days), placeholderData: keepPreviousData });

  if (q.isError) return <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  if (!q.data) {
    return (
      <div className="flex flex-col gap-6">
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[104px] rounded-lg" />)}</div>
        <Skeleton className="h-64 rounded-lg" />
      </div>
    );
  }
  const r = q.data;
  const c = r.current;
  const cur = c.currency;
  const ind = r.indicators;
  const rows = r.weekly.map((w) => ({ day: w.week, hours: w.hours }));

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-2xl text-ui text-fg-muted">{t('intro', { days: c.days })}</p>
        <ValueExportMenu days={days} />
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <MetricCard label={t('hoursSaved')} value={hours(c.hoursSaved)} delta={delta(r.change.hours)} deltaTone={tone(r.change.hours)} hint={t('previous', { value: hours(r.previous.hoursSaved) })} />
        <MetricCard
          label={t('costAvoided')} value={c.costAvoided === null ? '—' : money(c.costAvoided, cur)} delta={delta(r.change.costAvoided)} deltaTone={tone(r.change.costAvoided)}
          hint={c.rate === null ? t('noRate') : t(c.rateBasis === 'outside_counsel' ? 'atOutsideRate' : 'atBlendedRate', { rate: money(c.rate, cur) })}
        />
        <MetricCard label={t('activities')} value={c.activities.toLocaleString(appLocale())} delta={delta(r.change.activities)} deltaTone={tone(r.change.activities)} hint={t('previous', { value: r.previous.activities.toLocaleString(appLocale()) })} />
        <MetricCard label={t('intakeSla')} value={pct(ind.intakeSlaAttainment)} hint={t('intakeSlaHint', { met: ind.intakeSlaMet, due: ind.intakeDueResolved })} />
      </div>

      <Notice tone="info" icon={<Info className="h-4 w-4" />}>{t('caveat')}{!c.configured && <> {t('defaultsInUse')}</>}</Notice>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card className="p-5">
          <SectionTitle>{t('weekly')}</SectionTitle>
          <div className="h-56 w-full" role="img" aria-label={t('weeklyAria')}>
            <LazySeriesChart kind="bar" rows={rows} series={[{ key: 'hours', label: t('hoursSaved') }]} fmt={(n) => n.toLocaleString(appLocale(), { maximumFractionDigits: 0 })} allowDecimals={false} areaName={t('hoursSaved')} gradientId="valueWeekly" />
          </div>
        </Card>
        <section aria-labelledby="value-activity-heading" className="min-w-0">
          <SectionTitle id="value-activity-heading">{t('byActivity')}</SectionTitle>
          <TableContainer>
            <Table className="min-w-[420px]">
              <TableHeader>
                <TableRow><TableHead>{t('colActivity')}</TableHead><TableHead numeric>{t('colCount')}</TableHead><TableHead numeric>{t('colMinutes')}</TableHead><TableHead numeric>{t('colHours')}</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {c.byActivity.map((a) => (
                  <TableRow key={a.activity}>
                    <TableCell>{ta(a.activity)}</TableCell>
                    <TableCell numeric>{a.count.toLocaleString(appLocale())}</TableCell>
                    <TableCell numeric className="text-fg-muted">{a.minutes ? a.minutes : '—'}</TableCell>
                    <TableCell numeric>{a.hours.toLocaleString(appLocale(), { maximumFractionDigits: 1 })}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </section>
      </div>

      <WhenVisible minHeight={320}>
        <div className="grid gap-6 xl:grid-cols-2">
          <Breakdown title={t('byPracticeArea')} rows={r.byPracticeArea} currency={cur} label={(x) => (x.key === 'Unassigned' ? t('unassigned') : x.label)} />
          <Breakdown
            title={t('byMatter')} rows={r.byMatter} currency={cur}
            label={(x) => (x.key ? <Link className="hover:underline" href={`/matters/${x.key}`}>{x.label}</Link> : t('noMatter'))}
          />
        </div>
        <section className="mt-8" aria-labelledby="value-quality-heading">
          <SectionTitle id="value-quality-heading">{t('serviceLevels')}</SectionTitle>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <MetricCard label={t('intakeResolved')} value={ind.intakeResolved.toLocaleString(appLocale())} />
            <MetricCard label={t('playbookAcceptance')} value={pct(ind.playbookAcceptanceRate)} hint={t('playbookHint', { accepted: ind.findingsAccepted, rejected: ind.findingsRejected })} />
            <MetricCard label={t('contractsReviewed')} value={ind.contractsReviewed.toLocaleString(appLocale())} />
            <MetricCard label={t('contractsPerReviewer')} value={ind.contractsPerReviewer === null ? '—' : ind.contractsPerReviewer.toLocaleString(appLocale())} hint={t('reviewers', { count: ind.reviewers })} />
          </div>
        </section>
      </WhenVisible>

      <WhenVisible minHeight={320}>
        <IntakeSlaPanel intake={r.intake} />
      </WhenVisible>

      <WhenVisible minHeight={520}>
        <ValueAssumptionsForm />
      </WhenVisible>
    </div>
  );
}

function Breakdown({ title, rows, currency, label }: {
  title: string; rows: ValueBreakdownRowDTO[]; currency: string; label: (r: ValueBreakdownRowDTO) => React.ReactNode;
}) {
  const t = useTranslations('valueP13.value');
  return (
    <section className="min-w-0">
      <SectionTitle>{title}</SectionTitle>
      {rows.length === 0 ? <Card><EmptyState compact title={t('noActivity')} /></Card> : (
        <TableContainer>
          <Table className="min-w-[420px]">
            <TableHeader>
              <TableRow><TableHead>{t('colName')}</TableHead><TableHead numeric>{t('colCount')}</TableHead><TableHead numeric>{t('colHours')}</TableHead><TableHead numeric>{t('colCost')}</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((x) => (
                <TableRow key={x.key || '_none'}>
                  <TableCell truncate className="font-medium">{label(x)}</TableCell>
                  <TableCell numeric>{x.count.toLocaleString(appLocale())}</TableCell>
                  <TableCell numeric>{x.hours.toLocaleString(appLocale(), { maximumFractionDigits: 1 })}</TableCell>
                  <TableCell numeric className="text-fg-muted">{x.costAvoided === null ? '—' : money(x.costAvoided, currency)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </section>
  );
}

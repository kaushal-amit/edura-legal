'use client';
// Phase 13 — V: intake service levels (time to first response, time to resolution, share within SLA) overall and by
// request type and priority. Shared by Insights → Value and Insights → Adoption.
import { useTranslations } from 'next-intl';
import type { IntakeSlaDTO, IntakeSlaRowDTO } from '@edura/shared';
import { Card, EmptyState, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { MetricCard, SectionTitle } from '@/components/insights/metrics';
import { appLocale } from '@/lib/utils';

const pct = (n: number | null) => (n === null ? '—' : `${Math.round(n * 100)}%`);

export function IntakeSlaPanel({ intake }: { intake: IntakeSlaDTO }) {
  const t = useTranslations('valueP13.intake');
  const h = (n: number | null) => (n === null ? '—' : t('hours', { hours: n.toLocaleString(appLocale(), { maximumFractionDigits: 1 }) }));
  const priority = (k: string) => (['low', 'normal', 'high', 'urgent'].includes(k) ? t(`priorities.${k}` as 'priorities.low') : k);
  const table = (title: string, rows: IntakeSlaRowDTO[], label: (k: string) => string) => (
    <div className="min-w-0">
      <h3 className="mb-2 text-ui font-medium text-fg-muted">{title}</h3>
      <TableContainer>
        <Table className="min-w-[480px]">
          <TableHeader>
            <TableRow>
              <TableHead>{title}</TableHead><TableHead numeric>{t('colRequests')}</TableHead><TableHead numeric>{t('colFirstResponse')}</TableHead>
              <TableHead numeric>{t('colResolution')}</TableHead><TableHead numeric>{t('colWithinSla')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.key}>
                <TableCell truncate className="font-medium">{label(r.label)}</TableCell>
                <TableCell numeric>{r.requests}</TableCell>
                <TableCell numeric className="text-fg-muted">{h(r.medianFirstResponseHours)}</TableCell>
                <TableCell numeric className="text-fg-muted">{h(r.medianResolutionHours)}</TableCell>
                <TableCell numeric>{pct(r.rate)}{r.measured ? <span className="ml-1 text-2xs text-fg-subtle">({r.met}/{r.measured})</span> : null}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </div>
  );
  return (
    <section aria-labelledby="intake-sla-heading">
      <SectionTitle id="intake-sla-heading">{t('title')}</SectionTitle>
      {intake.requests === 0 ? <Card><EmptyState compact title={t('none')} /></Card> : (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <MetricCard label={t('withinSla')} value={pct(intake.rate)} hint={t('withinSlaHint', { met: intake.met, measured: intake.measured })} />
            <MetricCard label={t('firstResponse')} value={h(intake.medianFirstResponseHours)} hint={t('median')} />
            <MetricCard label={t('resolution')} value={h(intake.medianResolutionHours)} hint={t('median')} />
            <MetricCard label={t('received')} value={intake.requests.toLocaleString(appLocale())} hint={t('openHint', { open: intake.open, overdue: intake.openOverdue })} />
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            {table(t('byType'), intake.byType, (k) => (k === 'Other' ? t('otherType') : k))}
            {table(t('byPriority'), intake.byPriority, priority)}
          </div>
        </div>
      )}
    </section>
  );
}

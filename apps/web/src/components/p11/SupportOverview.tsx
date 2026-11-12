'use client';
// Phase 11 — B3: Settings → Help & support: the workspace's support tier (from the plan), target response and
// resolution times, open requests, and a monthly uptime summary from GET /api/status (hidden when it is unavailable).
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, LifeBuoy } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { SUPPORT_SEVERITIES, type SupportOverviewDTO } from '@edura/shared';
import {
  Card, ErrorState, SettingsSection, Skeleton, StatusDot, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow, buttonVariants,
} from '@/components/ui';
import { errorMessage } from '@/lib/hooks';
import { api } from '@/lib/api';

export const SUPPORT_OVERVIEW_KEY = ['support', 'overview'] as const;
export const useSupportOverview = () => useQuery({ queryKey: SUPPORT_OVERVIEW_KEY, queryFn: () => api.get<SupportOverviewDTO>('/support/overview'), staleTime: 60_000 });

interface StatusLike { overall?: string; uptime?: { days?: { date: string; uptime: number | null }[] } }

/** Monthly averages of the daily uptime series (newest month first). */
export function monthlyUptime(days: { date: string; uptime: number | null }[]): { month: string; uptime: number }[] {
  const by = new Map<string, number[]>();
  for (const d of days) {
    if (d.uptime == null) continue;
    const m = d.date.slice(0, 7);
    by.set(m, [...(by.get(m) ?? []), d.uptime]);
  }
  return [...by.entries()].map(([month, v]) => ({ month, uptime: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 }))
    .sort((a, b) => b.month.localeCompare(a.month));
}

export function TargetsTable({ overview }: { overview: SupportOverviewDTO }) {
  const t = useTranslations('p11.support');
  const dur = (h: number | null) => (h == null ? t('tier.roadmap') : h >= 48 && h % 24 === 0 ? t('tier.days', { count: h / 24 }) : t('tier.hours', { count: h }));
  return (
    <TableContainer>
      <Table>
        <TableHeader><TableRow>
          <TableHead>{t('fields.severity')}</TableHead><TableHead>{t('tier.response')}</TableHead><TableHead>{t('tier.resolution')}</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {SUPPORT_SEVERITIES.map((s) => (
            <TableRow key={s}>
              <TableCell><div className="font-medium">{t(`severity.${s}`)}</div><div className="text-2xs text-fg-subtle">{t(`severityHint.${s}`)}</div></TableCell>
              <TableCell className="tabular-nums">{dur(overview.targets[s].responseHours)}</TableCell>
              <TableCell className="tabular-nums">{dur(overview.targets[s].resolutionHours)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function UptimeSummary() {
  const t = useTranslations('p11.support.uptime');
  const format = useFormatter();
  // The status endpoint may not exist on every deployment: any error simply hides the figures.
  const status = useQuery({
    queryKey: ['public-status'],
    queryFn: async () => { const r = await fetch('/api/status', { credentials: 'include' }); if (!r.ok) throw new Error(String(r.status)); return r.json() as Promise<StatusLike>; },
    retry: false, staleTime: 60_000,
  });
  const months = monthlyUptime(status.data?.uptime?.days ?? []).slice(0, 3);
  const tone = status.data?.overall === 'operational' ? 'positive' : status.data?.overall === 'down' ? 'negative' : 'caution';
  return (
    <SettingsSection title={t('title')} description={t('description')}
      actions={<a href="/status" target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>{t('statusPage')}<ArrowUpRight className="h-3.5 w-3.5" /></a>}>
      {status.isLoading ? <Skeleton className="h-24 rounded-lg" /> : !status.data ? (
        <Card className="p-4 text-ui text-fg-muted">{t('noData')}</Card>
      ) : (
        <Card className="flex flex-col gap-3 p-4">
          {status.data.overall && <StatusDot tone={tone} label={t(`current.${status.data.overall === 'operational' || status.data.overall === 'down' ? status.data.overall : 'degraded'}`)} />}
          {months.length ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {months.map((m) => (
                <div key={m.month} className="rounded-md border border-border bg-surface-raised px-3 py-2.5">
                  <div className="eyebrow">{format.dateTime(new Date(`${m.month}-01T00:00:00Z`), { month: 'long', year: 'numeric', timeZone: 'UTC' })}</div>
                  <div className="mt-1 text-2xl font-medium tabular-nums">{m.uptime.toFixed(2)}%</div>
                </div>
              ))}
            </div>
          ) : <p className="text-ui text-fg-muted">{t('noData')}</p>}
        </Card>
      )}
    </SettingsSection>
  );
}

export function SupportSettingsSection() {
  const t = useTranslations('p11.support');
  const overview = useSupportOverview();
  return (
    <div className="flex flex-col gap-10">
      <SettingsSection title={t('tier.title')}
        description={overview.data ? t('tier.description', { plan: overview.data.planName || '—', tier: t(`tier.names.${overview.data.tier}`) }) : undefined}
        actions={<Link href="/support" className={buttonVariants({ size: 'sm' })}><LifeBuoy className="h-4 w-4" />{t('viewRequests')}</Link>}>
        {overview.isLoading && <Skeleton className="h-56 rounded-lg" />}
        {overview.isError && <ErrorState title={t('loadError')} description={errorMessage(overview.error)} onRetry={() => overview.refetch()} />}
        {overview.data && (
          <>
            <p className="text-ui text-fg-muted">{t('openRequests', { count: overview.data.openCount })}</p>
            <TargetsTable overview={overview.data} />
          </>
        )}
      </SettingsSection>
      <UptimeSummary />
    </div>
  );
}

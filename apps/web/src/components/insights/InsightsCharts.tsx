'use client';
import { appLocale } from '@/lib/utils';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import {
  INSIGHT_GROUP_BY, INSIGHT_METRICS, type InsightGroupBy, type InsightMetric, type InsightsOverviewDTO, type InsightsSeriesDTO,
} from '@edura/shared';
import { Card, Select, Skeleton, EmptyState } from '@/components/ui';
import { api } from '@/lib/api';
import { axisTick, compact, dayLabel, SERIES_COLORS, tooltipStyle } from './chart';

/** Usage over time: one metric, optionally split into series. Fetched from /insights/timeseries. */
export function UsageTrend({ days }: { days: number }) {
  const t = useTranslations('insights.charts');
  const METRIC_LABEL = (m: InsightMetric) => t(`metrics.${m}`);
  const [metric, setMetric] = useState<InsightMetric>('feature_actions');
  const [groupBy, setGroupBy] = useState<InsightGroupBy>('feature');
  const q = useQuery({
    queryKey: ['insights', 'timeseries', { metric, groupBy, days }],
    queryFn: () => api.get<InsightsSeriesDTO>(`/insights/timeseries?metric=${metric}&groupBy=${groupBy}&days=${days}`),
  });
  const data = q.data;
  const isCost = metric === 'estimated_cost';
  const fmt = (n: number) => (isCost ? `$${n.toLocaleString(appLocale(), { maximumFractionDigits: 2 })}` : compact.format(n));
  const grouped = data && data.groupBy !== 'none';

  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-display text-lg leading-tight">{t('overTime', { metric: METRIC_LABEL(metric) })}</h2>
        <Select aria-label={t('metric')} value={metric} onChange={(e) => setMetric(e.target.value as InsightMetric)} className="w-44">
          {INSIGHT_METRICS.map((m) => <option key={m} value={m}>{METRIC_LABEL(m)}</option>)}
        </Select>
        <Select aria-label={t('splitBy')} value={groupBy} onChange={(e) => setGroupBy(e.target.value as InsightGroupBy)} className="w-40">
          {INSIGHT_GROUP_BY.map((g) => <option key={g} value={g}>{t(`groups.${g}`)}</option>)}
        </Select>
      </div>

      {q.isLoading && <Skeleton className="h-64 w-full rounded-md" />}
      {q.isError && <EmptyState compact title={t('loadError')} description={t('loadErrorDescription')} />}
      {data && data.note && <p className="mb-2 text-xs text-fg-subtle">{data.note}</p>}
      {data && !grouped && data.rows.every((r) => Number(r.all ?? 0) === 0) && (
        <p className="py-16 text-center text-ui text-fg-subtle">{t('noActivity')}</p>
      )}
      {data && (!grouped ? !data.rows.every((r) => Number(r.all ?? 0) === 0) : true) && (
        <div className="h-64 w-full" role="img" aria-label={t('chartAria', { metric: METRIC_LABEL(metric), days })}>
          <ResponsiveContainer width="100%" height="100%">
            {grouped ? (
              <BarChart data={data.rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="day" tickFormatter={dayLabel} tick={axisTick} tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tick={axisTick} tickFormatter={fmt} tickLine={false} axisLine={false} width={48} allowDecimals={isCost} />
                <Tooltip contentStyle={tooltipStyle} labelFormatter={(d) => dayLabel(String(d))} formatter={(v) => fmt(Number(v))} cursor={{ fill: 'var(--surface-2)' }} />
                <Legend wrapperStyle={{ fontSize: 12, color: 'var(--fg-muted)' }} iconType="circle" iconSize={8} />
                {data.series.map((s, i) => (
                  <Bar key={s.key} dataKey={s.key} name={s.label} stackId="a" fill={SERIES_COLORS[i % SERIES_COLORS.length]} />
                ))}
              </BarChart>
            ) : (
              <AreaChart data={data.rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  <linearGradient id="insightsFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="day" tickFormatter={dayLabel} tick={axisTick} tickLine={false} axisLine={false} minTickGap={24} />
                <YAxis tick={axisTick} tickFormatter={fmt} tickLine={false} axisLine={false} width={48} allowDecimals={isCost} />
                <Tooltip contentStyle={tooltipStyle} labelFormatter={(d) => dayLabel(String(d))} formatter={(v) => [fmt(Number(v)), METRIC_LABEL(metric)]} />
                <Area type="monotone" dataKey="all" stroke="var(--accent)" strokeWidth={2} fill="url(#insightsFill)" name={METRIC_LABEL(metric)} />
              </AreaChart>
            )}
          </ResponsiveContainer>
        </div>
      )}
      <p className="mt-3 text-xs text-fg-subtle">
        {isCost ? t('costNote') : t('countsNote')}
      </p>
    </Card>
  );
}

/** Feature breakdown from the overview (bar list with numbers). */
export function FeatureBreakdown({ overview }: { overview: InsightsOverviewDTO }) {
  const t = useTranslations('insights.charts');
  const rows = overview.byFeature;
  const max = Math.max(1, ...rows.map((r) => r.actions));
  return (
    <Card className="p-5">
      <h2 className="mb-4 font-display text-lg leading-tight">{t('actionsByFeature')}</h2>
      {rows.length === 0 ? (
        <p className="py-8 text-center text-ui text-fg-subtle">{t('noFeatureActivity')}</p>
      ) : (
        <ul className="flex flex-col gap-3.5">
          {rows.map((r) => (
            <li key={r.feature} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 text-ui">
              <span className="truncate capitalize">{r.feature}</span>
              <span className="tabular-nums text-fg-muted">{r.actions.toLocaleString(appLocale())}</span>
              <span className="col-span-2 h-1 overflow-hidden rounded-full bg-surface-2">
                <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(2, (r.actions / max) * 100)}%` }} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

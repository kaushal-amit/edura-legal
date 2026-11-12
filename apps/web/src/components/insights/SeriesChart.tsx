'use client';
/**
 * The recharts time-series chart used by Insights (usage trend and "ask" answers). Kept in its own module so recharts
 * is only downloaded when a chart is shown: import it with `next/dynamic` (see `LazySeriesChart`).
 */
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { axisTick, dayLabel, SERIES_COLORS, tooltipStyle } from './chart';

export interface SeriesChartProps {
  kind: 'area' | 'bar';
  rows: Record<string, unknown>[];
  /** Stacked bar series (bar kind). */
  series?: { key: string; label: string }[];
  fmt: (n: number) => string;
  allowDecimals?: boolean;
  /** Name of the single area series (shown in the tooltip). */
  areaName: string;
  /** Unique id for the area gradient. */
  gradientId: string;
  legend?: boolean;
}

export default function SeriesChart({ kind, rows, series = [], fmt, allowDecimals, areaName, gradientId, legend }: SeriesChartProps) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      {kind === 'bar' ? (
        <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="day" tickFormatter={dayLabel} tick={axisTick} tickLine={false} axisLine={false} minTickGap={24} />
          <YAxis tick={axisTick} tickFormatter={fmt} tickLine={false} axisLine={false} width={48} allowDecimals={allowDecimals} />
          <Tooltip contentStyle={tooltipStyle} labelFormatter={(d) => dayLabel(String(d))} formatter={(v) => fmt(Number(v))} cursor={{ fill: 'var(--surface-2)' }} />
          {legend && <Legend wrapperStyle={{ fontSize: 12, color: 'var(--fg-muted)' }} iconType="circle" iconSize={8} />}
          {series.map((s, i) => (
            <Bar key={s.key} dataKey={s.key} name={s.label} stackId="a" fill={SERIES_COLORS[i % SERIES_COLORS.length]} />
          ))}
        </BarChart>
      ) : (
        <AreaChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.28} />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="day" tickFormatter={dayLabel} tick={axisTick} tickLine={false} axisLine={false} minTickGap={24} />
          <YAxis tick={axisTick} tickFormatter={fmt} tickLine={false} axisLine={false} width={48} allowDecimals={allowDecimals} />
          <Tooltip contentStyle={tooltipStyle} labelFormatter={(d) => dayLabel(String(d))} formatter={(v) => [fmt(Number(v)), areaName]} />
          <Area type="monotone" dataKey="all" stroke="var(--accent)" strokeWidth={2} fill={`url(#${gradientId})`} name={areaName} />
        </AreaChart>
      )}
    </ResponsiveContainer>
  );
}

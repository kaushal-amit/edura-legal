'use client';
import * as React from 'react';
import { useTranslations } from 'next-intl';

type Loose = { (key: string, values?: Record<string, string | number>): string; has(key: string): boolean };

/** Localised labels for the shared eval enums (run status, mode, feature, metric). Unknown values fall back to the raw value. */
export function useEvalLabels() {
  const t = useTranslations('quality.labels') as unknown as Loose;
  const known = (group: string, key: string, fallback: string) => (t.has(`${group}.${key}`) ? t(`${group}.${key}`) : fallback);
  return {
    status: (s: string) => known('status', s, s.replace(/_/g, ' ')),
    mode: (m: string) => known('mode', m, m),
    feature: (f: string, fallback: string = f) => known('feature', f, fallback),
    metric: (name: string) => (name.startsWith('rubric_')
      ? t('rubric', { name: name.slice('rubric_'.length).replace(/_/g, ' ') })
      : known('metric', name, name.replace(/_/g, ' '))),
    rubricName: (id: string) => id.replace(/_/g, ' '),
  };
}

export interface LinePoint { label: string; value: number | null; hint?: string }

/** Small dependency-free SVG line chart for a 0..1 metric over runs (oldest first). */
export function MetricLineChart({ points, ariaLabel }: { points: LinePoint[]; ariaLabel: string }) {
  const t = useTranslations('quality.chart');
  const W = 320;
  const H = 120;
  const pad = { l: 28, r: 8, t: 8, b: 18 };
  const xs = (i: number) => pad.l + (points.length <= 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (points.length - 1));
  const ys = (v: number) => pad.t + (1 - Math.min(1, Math.max(0, v))) * (H - pad.t - pad.b);
  const drawn = points.map((p, i) => ({ ...p, x: xs(i), y: p.value === null ? null : ys(p.value) }));
  const path = drawn.filter((p) => p.y !== null).map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${(p.y as number).toFixed(1)}`).join(' ');
  const valid = points.filter((p) => p.value !== null).length;
  return (
    <figure className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel} className="h-auto w-full text-fg-subtle">
        {[0, 0.5, 1].map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={ys(g)} y2={ys(g)} stroke="var(--border)" />
            <text x={pad.l - 4} y={ys(g) + 3} textAnchor="end" fontSize={10} fill="currentColor">{Math.round(g * 100)}%</text>
          </g>
        ))}
        {path && <path d={path} fill="none" stroke="var(--accent)" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />}
        {drawn.map((p, i) => (p.y === null ? null : (
          <circle key={i} cx={p.x} cy={p.y} r={3} fill="var(--surface)" stroke="var(--accent)" strokeWidth={1.75}>
            <title>{`${p.label}: ${Math.round((p.value as number) * 100)}%${p.hint ? ` (${p.hint})` : ''}`}</title>
          </circle>
        )))}
        {points.length > 0 && (
          <text x={pad.l} y={H - 4} fontSize={10} fill="currentColor">{points[0]!.label}</text>
        )}
        {points.length > 1 && (
          <text x={W - pad.r} y={H - 4} fontSize={10} textAnchor="end" fill="currentColor">{points[points.length - 1]!.label}</text>
        )}
      </svg>
      {valid === 0 && <figcaption className="mt-1 text-xs text-fg-subtle">{t('noRuns')}</figcaption>}
    </figure>
  );
}

/** Percentage text for a 0..1 value, or an em dash. */
export function pct(v: number | null | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—';
}

export function usd(v: number | null | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? `$${v.toFixed(v < 1 ? 3 : 2)}` : '—';
}

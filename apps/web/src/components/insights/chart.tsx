'use client';
/** Shared chart styling: tokens for axes, grid and tooltips so the charts read well in light and dark themes. */
/** Muted, token-based series palette (re-themes with light and dark). */
export const SERIES_COLORS = ['var(--accent)', 'var(--info)', 'var(--caution)', 'var(--positive)', 'var(--negative)', 'var(--fg-subtle)', 'var(--border-strong)', 'var(--fg-muted)'];

export const axisTick = { fill: 'var(--fg-subtle)', fontSize: 11 } as const;

export const tooltipStyle = {
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  color: 'var(--fg)',
  fontSize: 12,
  boxShadow: 'var(--shadow-pop, var(--shadow-lg))',
} as const;

import { appLocale } from '@/lib/utils';
export { compact } from '@/lib/utils';
export const money = (n: number, currency = 'USD') =>
  new Intl.NumberFormat(appLocale(), { style: 'currency', currency, maximumFractionDigits: n >= 100 ? 0 : 2 }).format(n);

export function dayLabel(d: string): string {
  return new Date(d + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

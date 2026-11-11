'use client';
/** Shared chart styling: tokens for axes, grid and tooltips so the charts read well in light and dark themes. */
export const SERIES_COLORS = ['#0f766e', '#4f46e5', '#b45309', '#be185d', '#0369a1', '#65a30d', '#7c3aed', '#64748b'];

export const axisTick = { fill: 'var(--fg-subtle)', fontSize: 11 } as const;

export const tooltipStyle = {
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 6,
  color: 'var(--fg)',
  fontSize: 12,
  boxShadow: 'var(--shadow-lg)',
} as const;

export const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
export const money = (n: number, currency = 'USD') =>
  new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: n >= 100 ? 0 : 2 }).format(n);

export function dayLabel(d: string): string {
  return new Date(d + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

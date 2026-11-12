'use client';
// Phase 5 — Settings → Security (agent S): small shared helpers.
import type { SecurityStatusTone } from '@edura/shared';
import { Badge } from '@/components/ui';

export const fmtDateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
export const fmtNumber = (n: number) => n.toLocaleString();
export const fmtUsd = (n: number) => `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 })}`;

const TONE: Record<SecurityStatusTone, 'positive' | 'caution' | 'negative' | 'neutral'> = { ok: 'positive', warn: 'caution', error: 'negative', off: 'neutral' };
export function ToneBadge({ tone, children }: { tone: SecurityStatusTone; children: React.ReactNode }) {
  return <Badge variant="dot" tone={TONE[tone]}>{children}</Badge>;
}

export const th = 'px-3 py-2 text-left text-2xs font-medium uppercase tracking-wide text-fg-subtle';
export const td = 'px-3 py-2.5 align-middle text-ui';

/** A labelled meter (usage against a limit). */
export function Meter({ ratio, label }: { ratio: number; label: string }) {
  const pct = Math.min(100, Math.round(ratio * 100));
  const color = ratio >= 1 ? 'bg-negative' : ratio >= 0.8 ? 'bg-caution' : 'bg-accent';
  return (
    <div className="flex min-w-[120px] flex-col gap-1">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}>
        <div className={`h-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-2xs text-fg-subtle">{label}</span>
    </div>
  );
}

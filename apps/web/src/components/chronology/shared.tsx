'use client';
import type {
  ChronologyFactStatus, ChronologyInconsistencyKind, ChronologySignificance, ChronologySourceStatus, ChronologyStatusValue,
} from '@edura/shared';
import { useTranslations } from 'next-intl';
import { Badge, StatusDot } from '@/components/ui';
import { api } from '@/lib/api';
import { genericErrorText } from '@/lib/generic-error';

type Tone = 'neutral' | 'accent' | 'positive' | 'caution' | 'negative';

export function errText(e: unknown, fallback = genericErrorText()): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '';
  try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return ''; }
}

const STATUS_META: Record<ChronologyStatusValue, { key: string; tone: Tone }> = {
  idle: { key: 'idle', tone: 'neutral' },
  extracting: { key: 'extracting', tone: 'accent' },
  analyzing: { key: 'analyzing', tone: 'accent' },
  ready: { key: 'ready', tone: 'positive' },
  failed: { key: 'failed', tone: 'negative' },
};
export function ChronologyStatusBadge({ status }: { status: ChronologyStatusValue }) {
  const t = useTranslations('chronologies.shared');
  const m = STATUS_META[status] ?? STATUS_META.idle;
  return <StatusDot tone={m.tone} pulse={status === 'extracting' || status === 'analyzing'} label={t(`status.${m.key}`)} className="text-xs" />;
}

export const SIGNIFICANCE_META: Record<ChronologySignificance, { key: string; tone: Tone; dot: string }> = {
  key: { key: 'key', tone: 'negative', dot: 'bg-negative' },
  relevant: { key: 'relevant', tone: 'accent', dot: 'bg-accent' },
  background: { key: 'background', tone: 'neutral', dot: 'bg-fg-subtle' },
};
export function SignificanceBadge({ value, className }: { value: ChronologySignificance; className?: string }) {
  const t = useTranslations('chronologies.shared');
  const m = SIGNIFICANCE_META[value];
  return <Badge variant="dot" tone={m.tone} className={className}>{t(`significance.${m.key}`)}</Badge>;
}

export const FACT_STATUS_META: Record<ChronologyFactStatus, { key: string; tone: Tone }> = {
  proposed: { key: 'proposed', tone: 'caution' },
  accepted: { key: 'accepted', tone: 'positive' },
  rejected: { key: 'rejected', tone: 'neutral' },
};
export function FactStatusBadge({ value }: { value: ChronologyFactStatus }) {
  const t = useTranslations('chronologies.shared');
  const m = FACT_STATUS_META[value];
  return <Badge variant="dot" tone={m.tone}>{t(`factStatus.${m.key}`)}</Badge>;
}

export const INCONSISTENCY_META: Record<ChronologyInconsistencyKind, { key: string; tone: Tone }> = {
  conflict: { key: 'conflict', tone: 'negative' },
  date_mismatch: { key: 'dateMismatch', tone: 'caution' },
  gap: { key: 'gap', tone: 'neutral' },
  challenge: { key: 'challenge', tone: 'negative' },
};

const SOURCE_META: Record<ChronologySourceStatus, { key: string; tone: Tone }> = {
  pending: { key: 'pending', tone: 'neutral' },
  extracting: { key: 'extracting', tone: 'accent' },
  done: { key: 'done', tone: 'positive' },
  failed: { key: 'failed', tone: 'negative' },
};
export function SourceStatusBadge({ status }: { status: ChronologySourceStatus }) {
  const t = useTranslations('chronologies.shared');
  const m = SOURCE_META[status];
  return <Badge variant="dot" tone={m.tone}>{t(`sourceStatus.${m.key}`)}</Badge>;
}

/** Text without the "(mock) " prefix the offline model adds (kept for the badge only). */
export function stripMock(s: string): { text: string; mock: boolean } {
  return s.startsWith('(mock) ') ? { text: s.slice(7), mock: true } : { text: s, mock: false };
}

/** Download a file from an API GET route (credentials included), with a readable error. */
export async function downloadFrom(path: string, fallbackName: string): Promise<void> {
  const res = await fetch(api.url(path), { credentials: 'include' });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { message?: string } | null;
    throw new Error(body?.message ?? res.statusText);
  }
  const name = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get('Content-Disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = name ? decodeURIComponent(name) : fallbackName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

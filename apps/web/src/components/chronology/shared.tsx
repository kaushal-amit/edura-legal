'use client';
import type {
  ChronologyFactStatus, ChronologyInconsistencyKind, ChronologySignificance, ChronologySourceStatus, ChronologyStatusValue,
} from '@edura/shared';
import { Badge } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

type Tone = 'neutral' | 'accent' | 'positive' | 'caution' | 'negative';

export function errText(e: unknown, fallback = 'Something went wrong'): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '';
  try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return ''; }
}

const STATUS_META: Record<ChronologyStatusValue, { label: string; tone: Tone }> = {
  idle: { label: 'Not started', tone: 'neutral' },
  extracting: { label: 'Extracting facts', tone: 'accent' },
  analyzing: { label: 'Analysing', tone: 'accent' },
  ready: { label: 'Ready', tone: 'positive' },
  failed: { label: 'Failed', tone: 'negative' },
};
export function ChronologyStatusBadge({ status }: { status: ChronologyStatusValue }) {
  const m = STATUS_META[status] ?? STATUS_META.idle;
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

export const SIGNIFICANCE_META: Record<ChronologySignificance, { label: string; tone: Tone; dot: string }> = {
  key: { label: 'Key', tone: 'negative', dot: 'bg-negative' },
  relevant: { label: 'Relevant', tone: 'accent', dot: 'bg-accent' },
  background: { label: 'Background', tone: 'neutral', dot: 'bg-fg-subtle' },
};
export function SignificanceBadge({ value, className }: { value: ChronologySignificance; className?: string }) {
  const m = SIGNIFICANCE_META[value];
  return <Badge tone={m.tone} className={className}><span className={cn('h-1.5 w-1.5 rounded-full', m.dot)} aria-hidden />{m.label}</Badge>;
}

export const FACT_STATUS_META: Record<ChronologyFactStatus, { label: string; tone: Tone }> = {
  proposed: { label: 'Proposed', tone: 'caution' },
  accepted: { label: 'Accepted', tone: 'positive' },
  rejected: { label: 'Rejected', tone: 'neutral' },
};
export function FactStatusBadge({ value }: { value: ChronologyFactStatus }) {
  const m = FACT_STATUS_META[value];
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

export const INCONSISTENCY_META: Record<ChronologyInconsistencyKind, { label: string; tone: Tone }> = {
  conflict: { label: 'Conflict', tone: 'negative' },
  date_mismatch: { label: 'Date mismatch', tone: 'caution' },
  gap: { label: 'Gap', tone: 'neutral' },
  challenge: { label: 'Challenges an accepted fact', tone: 'negative' },
};

const SOURCE_META: Record<ChronologySourceStatus, { label: string; tone: Tone }> = {
  pending: { label: 'Pending', tone: 'neutral' },
  extracting: { label: 'Extracting', tone: 'accent' },
  done: { label: 'Done', tone: 'positive' },
  failed: { label: 'Failed', tone: 'negative' },
};
export function SourceStatusBadge({ status }: { status: ChronologySourceStatus }) {
  const m = SOURCE_META[status];
  return <Badge tone={m.tone}>{m.label}</Badge>;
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

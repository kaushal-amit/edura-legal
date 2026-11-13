'use client';
import type {
  ContractFindingLabel, ContractRiskLevel, ContractStatus, ContractTrend, PlaybookSeverity,
} from '@edura/shared';
import { ArrowDownRight, ArrowUpRight, Minus, Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge, StatusDot } from '@/components/ui';
import { cn } from '@/lib/utils';
import { genericErrorText } from '@/lib/generic-error';

export const LABEL_META: Record<ContractFindingLabel, { key: string; tone: 'positive' | 'caution' | 'negative' | 'neutral'; dot: string }> = {
  aligned: { key: 'aligned', tone: 'positive', dot: 'bg-positive' },
  needs_review: { key: 'needsReview', tone: 'caution', dot: 'bg-caution' },
  deviates: { key: 'deviates', tone: 'negative', dot: 'bg-negative' },
  not_found: { key: 'notFound', tone: 'neutral', dot: 'bg-fg-subtle' },
};
export const LABEL_ORDER: ContractFindingLabel[] = ['deviates', 'needs_review', 'not_found', 'aligned'];

export function LabelChip({ label, className }: { label: ContractFindingLabel | null; className?: string }) {
  const t = useTranslations('contracts.shared');
  if (!label) return <Badge variant="dot" className={className}>{t('labels.pending')}</Badge>;
  const m = LABEL_META[label];
  return <Badge variant="dot" tone={m.tone} className={className}>{t(`labels.${m.key}`)}</Badge>;
}

const STATUS_META: Record<ContractStatus, { key: string; tone: 'positive' | 'caution' | 'negative' | 'neutral' | 'accent' }> = {
  intake: { key: 'intake', tone: 'neutral' },
  reviewing: { key: 'reviewing', tone: 'accent' },
  reviewed: { key: 'reviewed', tone: 'positive' },
  negotiating: { key: 'negotiating', tone: 'caution' },
  signed: { key: 'signed', tone: 'positive' },
  failed: { key: 'failed', tone: 'negative' },
};
/** Contract status as a dot and text (lists, tables, meta lines). Pulses while the review runs. */
export function StatusBadge({ status, className }: { status: ContractStatus; className?: string }) {
  const t = useTranslations('contracts.shared');
  const m = STATUS_META[status] ?? STATUS_META.intake;
  return <StatusDot tone={m.tone} label={t(`status.${m.key}`)} pulse={status === 'reviewing'} className={className} />;
}

/** Risk as a quiet dot badge. `variant="soft"` gives the tinted pill for a single, prominent use. */
export function RiskBadge({ risk, variant = 'dot', className }: { risk: ContractRiskLevel | null; variant?: 'dot' | 'soft'; className?: string }) {
  const t = useTranslations('contracts.shared');
  if (!risk) return null;
  const tone = risk === 'high' ? 'negative' : risk === 'medium' ? 'caution' : 'positive';
  return <Badge variant={variant} tone={tone} className={className}>{t(`risk.${risk}`)}</Badge>;
}

export function SeverityTag({ severity }: { severity: PlaybookSeverity }) {
  const t = useTranslations('contracts.shared');
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-2xs font-medium uppercase tracking-[0.04em] text-fg-subtle">
      <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', severity === 'high' ? 'bg-negative' : severity === 'medium' ? 'bg-caution' : 'bg-fg-subtle/60')} />
      {t(`severity.${severity}`)}
    </span>
  );
}

export function TrendBadge({ trend }: { trend: ContractTrend }) {
  const t = useTranslations('contracts.shared');
  const cls = 'inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium';
  if (trend === 'improved') return <span className={cn(cls, 'text-positive')}><ArrowUpRight className="h-3.5 w-3.5" />{t('trend.improved')}</span>;
  if (trend === 'worsened') return <span className={cn(cls, 'text-negative')}><ArrowDownRight className="h-3.5 w-3.5" />{t('trend.worsened')}</span>;
  if (trend === 'new') return <span className={cn(cls, 'text-accent')}><Sparkles className="h-3.5 w-3.5" />{t('trend.new')}</span>;
  return <span className={cn(cls, 'text-fg-subtle')}><Minus className="h-3.5 w-3.5" />{t('trend.unchanged')}</span>;
}

/** Compact count pills for a contract's labels. */
export function LabelCounts({ counts, pending }: { counts: Record<ContractFindingLabel, number>; pending?: number }) {
  const t = useTranslations('contracts.shared');
  const any = LABEL_ORDER.some((l) => counts[l] > 0);
  if (!any && !pending) return <span className="text-xs text-fg-subtle">{t('notReviewed')}</span>;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {LABEL_ORDER.filter((l) => counts[l] > 0).map((l) => (
        <span key={l} title={t(`labels.${LABEL_META[l].key}`)} className="inline-flex items-center gap-1.5 text-xs tabular-nums text-fg-muted">
          {/* Phase 14 — F1: the counters are labelled (a bare "• 4 • 1 • 6" was unreadable). */}
          <span className={cn('h-1.5 w-1.5 rounded-full', LABEL_META[l].dot)} aria-hidden />{counts[l]}
          <span>{t(`labels.${LABEL_META[l].key}`)}</span>
        </span>
      ))}
      {!!pending && <span className="text-xs text-fg-subtle">{t('pendingCount', { count: pending })}</span>}
    </div>
  );
}

export function errText(e: unknown, fallback = genericErrorText()): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

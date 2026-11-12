'use client';
import type {
  ContractFindingLabel, ContractRiskLevel, ContractStatus, ContractTrend, PlaybookSeverity,
} from '@edura/shared';
import { ArrowDownRight, ArrowUpRight, Minus, Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/utils';

export const LABEL_META: Record<ContractFindingLabel, { key: string; tone: 'positive' | 'caution' | 'negative' | 'neutral'; dot: string }> = {
  aligned: { key: 'aligned', tone: 'positive', dot: 'bg-positive' },
  needs_review: { key: 'needsReview', tone: 'caution', dot: 'bg-caution' },
  deviates: { key: 'deviates', tone: 'negative', dot: 'bg-negative' },
  not_found: { key: 'notFound', tone: 'neutral', dot: 'bg-fg-subtle' },
};
export const LABEL_ORDER: ContractFindingLabel[] = ['deviates', 'needs_review', 'not_found', 'aligned'];

export function LabelChip({ label, className }: { label: ContractFindingLabel | null; className?: string }) {
  const t = useTranslations('contracts.shared');
  if (!label) return <Badge className={className}>{t('labels.pending')}</Badge>;
  const m = LABEL_META[label];
  return <Badge tone={m.tone} className={className}><span className={cn('h-1.5 w-1.5 rounded-full', m.dot)} aria-hidden />{t(`labels.${m.key}`)}</Badge>;
}

const STATUS_META: Record<ContractStatus, { key: string; tone: 'positive' | 'caution' | 'negative' | 'neutral' | 'accent' }> = {
  intake: { key: 'intake', tone: 'neutral' },
  reviewing: { key: 'reviewing', tone: 'accent' },
  reviewed: { key: 'reviewed', tone: 'positive' },
  negotiating: { key: 'negotiating', tone: 'caution' },
  signed: { key: 'signed', tone: 'positive' },
  failed: { key: 'failed', tone: 'negative' },
};
export function StatusBadge({ status }: { status: ContractStatus }) {
  const t = useTranslations('contracts.shared');
  const m = STATUS_META[status] ?? STATUS_META.intake;
  return <Badge tone={m.tone}>{t(`status.${m.key}`)}</Badge>;
}

export function RiskBadge({ risk }: { risk: ContractRiskLevel | null }) {
  const t = useTranslations('contracts.shared');
  if (!risk) return null;
  const tone = risk === 'high' ? 'negative' : risk === 'medium' ? 'caution' : 'positive';
  return <Badge tone={tone}>{t(`risk.${risk}`)}</Badge>;
}

export function SeverityTag({ severity }: { severity: PlaybookSeverity }) {
  const t = useTranslations('contracts.shared');
  return (
    <span className={cn('rounded px-1 py-px text-[10px] font-medium uppercase tracking-wide',
      severity === 'high' ? 'bg-negative-soft text-negative' : severity === 'medium' ? 'bg-caution-soft text-caution' : 'bg-surface-3 text-fg-muted')}>
      {t(`severity.${severity}`)}
    </span>
  );
}

export function TrendBadge({ trend }: { trend: ContractTrend }) {
  const t = useTranslations('contracts.shared');
  if (trend === 'improved') return <Badge tone="positive"><ArrowUpRight className="h-3 w-3" />{t('trend.improved')}</Badge>;
  if (trend === 'worsened') return <Badge tone="negative"><ArrowDownRight className="h-3 w-3" />{t('trend.worsened')}</Badge>;
  if (trend === 'new') return <Badge tone="accent"><Sparkles className="h-3 w-3" />{t('trend.new')}</Badge>;
  return <Badge><Minus className="h-3 w-3" />{t('trend.unchanged')}</Badge>;
}

/** Compact count pills for a contract's labels. */
export function LabelCounts({ counts, pending }: { counts: Record<ContractFindingLabel, number>; pending?: number }) {
  const t = useTranslations('contracts.shared');
  const any = LABEL_ORDER.some((l) => counts[l] > 0);
  if (!any && !pending) return <span className="text-xs text-fg-subtle">{t('notReviewed')}</span>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {LABEL_ORDER.filter((l) => counts[l] > 0).map((l) => (
        <span key={l} title={t(`labels.${LABEL_META[l].key}`)} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-1.5 py-0.5 text-[11px] tabular-nums text-fg-muted">
          <span className={cn('h-1.5 w-1.5 rounded-full', LABEL_META[l].dot)} aria-hidden />{counts[l]}
          <span className="sr-only">{t(`labels.${LABEL_META[l].key}`)}</span>
        </span>
      ))}
      {!!pending && <span className="text-[11px] text-fg-subtle">{t('pendingCount', { count: pending })}</span>}
    </div>
  );
}

export function errText(e: unknown, fallback = 'Something went wrong'): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

'use client';
import type {
  ContractFindingLabel, ContractRiskLevel, ContractStatus, ContractTrend, PlaybookSeverity,
} from '@edura/shared';
import { ArrowDownRight, ArrowUpRight, Minus, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/utils';

export const LABEL_META: Record<ContractFindingLabel, { label: string; tone: 'positive' | 'caution' | 'negative' | 'neutral'; dot: string }> = {
  aligned: { label: 'Aligned', tone: 'positive', dot: 'bg-positive' },
  needs_review: { label: 'Needs review', tone: 'caution', dot: 'bg-caution' },
  deviates: { label: 'Deviates', tone: 'negative', dot: 'bg-negative' },
  not_found: { label: 'Not found', tone: 'neutral', dot: 'bg-fg-subtle' },
};
export const LABEL_ORDER: ContractFindingLabel[] = ['deviates', 'needs_review', 'not_found', 'aligned'];

export function LabelChip({ label, className }: { label: ContractFindingLabel | null; className?: string }) {
  if (!label) return <Badge className={className}>Pending</Badge>;
  const m = LABEL_META[label];
  return <Badge tone={m.tone} className={className}><span className={cn('h-1.5 w-1.5 rounded-full', m.dot)} aria-hidden />{m.label}</Badge>;
}

const STATUS_META: Record<ContractStatus, { label: string; tone: 'positive' | 'caution' | 'negative' | 'neutral' | 'accent' }> = {
  intake: { label: 'Intake', tone: 'neutral' },
  reviewing: { label: 'Reviewing', tone: 'accent' },
  reviewed: { label: 'Reviewed', tone: 'positive' },
  negotiating: { label: 'Negotiating', tone: 'caution' },
  signed: { label: 'Signed', tone: 'positive' },
  failed: { label: 'Failed', tone: 'negative' },
};
export function StatusBadge({ status }: { status: ContractStatus }) {
  const m = STATUS_META[status] ?? STATUS_META.intake;
  return <Badge tone={m.tone}>{m.label}</Badge>;
}

export function RiskBadge({ risk }: { risk: ContractRiskLevel | null }) {
  if (!risk) return null;
  const tone = risk === 'high' ? 'negative' : risk === 'medium' ? 'caution' : 'positive';
  return <Badge tone={tone}>{risk[0]!.toUpperCase() + risk.slice(1)} risk</Badge>;
}

export function SeverityTag({ severity }: { severity: PlaybookSeverity }) {
  return (
    <span className={cn('rounded px-1 py-px text-[10px] font-medium uppercase tracking-wide',
      severity === 'high' ? 'bg-negative-soft text-negative' : severity === 'medium' ? 'bg-caution-soft text-caution' : 'bg-surface-3 text-fg-muted')}>
      {severity}
    </span>
  );
}

export function TrendBadge({ trend }: { trend: ContractTrend }) {
  if (trend === 'improved') return <Badge tone="positive"><ArrowUpRight className="h-3 w-3" />Improved</Badge>;
  if (trend === 'worsened') return <Badge tone="negative"><ArrowDownRight className="h-3 w-3" />Worsened</Badge>;
  if (trend === 'new') return <Badge tone="accent"><Sparkles className="h-3 w-3" />New</Badge>;
  return <Badge><Minus className="h-3 w-3" />Unchanged</Badge>;
}

/** Compact count pills for a contract's labels. */
export function LabelCounts({ counts, pending }: { counts: Record<ContractFindingLabel, number>; pending?: number }) {
  const any = LABEL_ORDER.some((l) => counts[l] > 0);
  if (!any && !pending) return <span className="text-xs text-fg-subtle">Not reviewed</span>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {LABEL_ORDER.filter((l) => counts[l] > 0).map((l) => (
        <span key={l} title={LABEL_META[l].label} className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-1.5 py-0.5 text-[11px] tabular-nums text-fg-muted">
          <span className={cn('h-1.5 w-1.5 rounded-full', LABEL_META[l].dot)} aria-hidden />{counts[l]}
          <span className="sr-only">{LABEL_META[l].label}</span>
        </span>
      ))}
      {!!pending && <span className="text-[11px] text-fg-subtle">{pending} pending</span>}
    </div>
  );
}

export function errText(e: unknown, fallback = 'Something went wrong'): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

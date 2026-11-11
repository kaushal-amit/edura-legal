'use client';
import { AlertCircle, CheckCircle2, Circle, CircleDashed, MinusCircle } from 'lucide-react';
import type { AgentRunStatus, PlanStep } from '@edura/shared';
import { Badge, Spinner } from '@/components/ui';
import { cn } from '@/lib/utils';

type Tone = 'neutral' | 'accent' | 'positive' | 'caution' | 'negative';
export const RUN_STATUS: Record<AgentRunStatus, { label: string; tone: Tone; busy: boolean }> = {
  planning: { label: 'Planning', tone: 'accent', busy: true },
  awaiting_approval: { label: 'Needs approval', tone: 'caution', busy: false },
  running: { label: 'Running', tone: 'accent', busy: true },
  awaiting_input: { label: 'Needs your input', tone: 'caution', busy: false },
  completed: { label: 'Completed', tone: 'positive', busy: false },
  failed: { label: 'Failed', tone: 'negative', busy: false },
  cancelled: { label: 'Cancelled', tone: 'neutral', busy: false },
};
export const isTerminal = (s: AgentRunStatus | undefined) => s === 'completed' || s === 'failed' || s === 'cancelled';

export function RunStatusBadge({ status, className }: { status: AgentRunStatus; className?: string }) {
  const s = RUN_STATUS[status] ?? RUN_STATUS.running;
  return (
    <Badge tone={s.tone} className={className}>
      {s.busy && <Spinner className="h-3 w-3 text-current" />}
      {s.label}
    </Badge>
  );
}

export function StepStatusIcon({ status, className }: { status: PlanStep['status']; className?: string }) {
  const cls = cn('h-4 w-4 shrink-0', className);
  switch (status) {
    case 'running': return <Spinner className={cn(cls, 'text-accent')} />;
    case 'done': return <CheckCircle2 className={cn(cls, 'text-positive')} aria-label="Done" />;
    case 'error': return <AlertCircle className={cn(cls, 'text-negative')} aria-label="Failed" />;
    case 'skipped': return <MinusCircle className={cn(cls, 'text-fg-subtle')} aria-label="Skipped" />;
    case 'pending': return <Circle className={cn(cls, 'text-border-strong')} aria-label="Pending" />;
    default: return <CircleDashed className={cn(cls, 'text-border-strong')} aria-label="Not started" />;
  }
}

export const PLAN_KINDS: { id: string; label: string }[] = [
  { id: 'retrieve', label: 'Find information' },
  { id: 'analyze', label: 'Analyse' },
  { id: 'grid', label: 'Review grid' },
  { id: 'draft', label: 'Draft' },
  { id: 'ask_user', label: 'Ask me' },
];
const EXTRA_KIND_LABELS: Record<string, string> = { map: 'Per-document review', checkpoint: 'Confirm' };
export const planKindLabel = (kind: string) => PLAN_KINDS.find((k) => k.id === kind)?.label ?? EXTRA_KIND_LABELS[kind] ?? kind.replace(/_/g, ' ');

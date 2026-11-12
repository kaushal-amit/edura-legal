'use client';
import { useTranslations } from 'next-intl';
import { AlertCircle, CheckCircle2, Circle, CircleDashed, MinusCircle } from 'lucide-react';
import type { AgentRunStatus, PlanStep } from '@edura/shared';
import { Spinner, StatusDot } from '@/components/ui';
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
/** Single source of truth for "n of m steps" on the run page and in the runs list. */
export const planDoneCount = (plan: Array<Pick<PlanStep, 'status'>>) => plan.filter((s) => s.status === 'done' || s.status === 'skipped').length;
export const isTerminal = (s: AgentRunStatus | undefined) => s === 'completed' || s === 'failed' || s === 'cancelled';

export function RunStatusBadge({ status, className }: { status: AgentRunStatus; className?: string }) {
  const t = useTranslations('agentsL.status');
  const s = RUN_STATUS[status] ?? RUN_STATUS.running;
  return <StatusDot tone={s.tone} pulse={s.busy} className={className} label={RUN_STATUS[status] ? t(status) : t('running')} />;
}

export function StepStatusIcon({ status, className }: { status: PlanStep['status']; className?: string }) {
  const t = useTranslations('agentsL.status');
  const cls = cn('h-4 w-4 shrink-0', className);
  switch (status) {
    case 'running': return <Spinner className={cn(cls, 'text-accent')} />;
    case 'done': return <CheckCircle2 className={cn(cls, 'text-positive')} aria-label={t('stepDone')} />;
    case 'error': return <AlertCircle className={cn(cls, 'text-negative')} aria-label={t('stepFailed')} />;
    case 'skipped': return <MinusCircle className={cn(cls, 'text-fg-subtle')} aria-label={t('stepSkipped')} />;
    case 'pending': return <Circle className={cn(cls, 'text-border-strong')} aria-label={t('stepPending')} />;
    default: return <CircleDashed className={cn(cls, 'text-border-strong')} aria-label={t('stepNotStarted')} />;
  }
}

export const PLAN_KINDS: { id: string; label: string }[] = [
  { id: 'retrieve', label: 'Find information' },
  { id: 'analyze', label: 'Analyse' },
  { id: 'grid', label: 'Review grid' },
  { id: 'draft', label: 'Draft' },
  { id: 'ask_user', label: 'Ask me' },
  { id: 'edit_file', label: 'Edit Office files' }, // Phase 8 — F
];
const EXTRA_KIND_LABELS: Record<string, string> = {
  map: 'Per-document review', checkpoint: 'Confirm',
  // Phase 8 — F
  branch: 'Branch', file_output: 'Save as a file', deep_analysis: 'Deep analysis', connector: 'Connector tool',
};
export const planKindLabel = (kind: string, t?: (key: string) => string) => {
  const known = PLAN_KINDS.some((k) => k.id === kind) || kind in EXTRA_KIND_LABELS;
  if (t && known) return t('kind.' + kind);
  return PLAN_KINDS.find((k) => k.id === kind)?.label ?? EXTRA_KIND_LABELS[kind] ?? kind.replace(/_/g, ' ');
};

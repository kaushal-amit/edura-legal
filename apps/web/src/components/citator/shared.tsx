'use client';
import { useTranslations } from 'next-intl';
import { CASE_TREATMENT_LABELS, CITE_FLAG_LABELS, type CaseTreatmentValue, type CiteFlag } from '@edura/shared';
import { Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui';
import { cn } from '@/lib/utils';

type Tone = 'neutral' | 'accent' | 'positive' | 'caution' | 'negative';

export const FLAG_META: Record<CiteFlag, { label: string; tone: Tone; dot: string }> = {
  red: { label: CITE_FLAG_LABELS.red, tone: 'negative', dot: 'bg-negative' },
  amber: { label: CITE_FLAG_LABELS.amber, tone: 'caution', dot: 'bg-caution' },
  green: { label: CITE_FLAG_LABELS.green, tone: 'positive', dot: 'bg-positive' },
  grey: { label: CITE_FLAG_LABELS.grey, tone: 'neutral', dot: 'bg-fg-subtle' },
};

export function FlagBadge({ flag, className }: { flag: CiteFlag; className?: string }) {
  const t = useTranslations('citator.shared');
  const m = FLAG_META[flag] ?? FLAG_META.grey;
  return (
    <Badge tone={m.tone} className={className}>
      <span className={cn('h-2 w-2 rounded-full', m.dot)} aria-hidden />
      {t('flag.' + (FLAG_META[flag] ? flag : 'grey'))}
    </Badge>
  );
}

const TREATMENT_TONE: Record<CaseTreatmentValue, Tone> = {
  overruled: 'negative', criticized: 'caution', questioned: 'caution', limited: 'caution', distinguished: 'caution',
  followed: 'positive', cited: 'neutral', unknown: 'neutral',
};

export function TreatmentBadge({ treatment }: { treatment: CaseTreatmentValue }) {
  const t = useTranslations('citator.shared');
  return <Badge tone={TREATMENT_TONE[treatment] ?? 'neutral'}>{CASE_TREATMENT_LABELS[treatment] ? t('treatment.' + treatment) : treatment}</Badge>;
}

/** The "AI-assessed" note shown with every flag and treatment. */
export function AiAssessedNote({ text, className }: { text: string; className?: string }) {
  return (
    <p className={cn('rounded-md border border-border bg-surface-2 px-3 py-2 text-xs text-fg-muted', className)}>
      <Sparkles className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-accent" aria-hidden />{text}
    </p>
  );
}

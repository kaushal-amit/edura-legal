'use client';
import { useTranslations } from 'next-intl';
import { RESEARCH_STATUS_LABELS, type ResearchSearchStatus, type ResearchSourceId, type ResearchStatusValue } from '@edura/shared';
import { Badge } from '@/components/ui';
import { genericErrorText } from '@/lib/generic-error';

type Tone = 'neutral' | 'accent' | 'positive' | 'caution' | 'negative';

const STATUS_TONE: Record<ResearchStatusValue, Tone> = {
  planning: 'accent', awaiting_approval: 'caution', running: 'accent', done: 'positive', failed: 'negative', cancelled: 'neutral',
};

export function ResearchStatusBadge({ status }: { status: ResearchStatusValue }) {
  const t = useTranslations('research.shared');
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{RESEARCH_STATUS_LABELS[status] ? t('status.' + status) : status}</Badge>;
}

/** Localised source names (proper nouns such as EUR-Lex stay as they are). */
export function useSourceLabel(): (s: ResearchSourceId) => string {
  const t = useTranslations('research.shared') as unknown as { (k: string): string; has(k: string): boolean };
  return (s) => (t.has(`source.${s}`) ? t(`source.${s}`) : SOURCE_LABEL[s]);
}

export const SOURCE_LABEL: Record<ResearchSourceId, string> = {
  edgar: 'SEC EDGAR', eurlex: 'EUR-Lex', courtlistener: 'CourtListener', ecfr: 'eCFR', uk_legislation: 'UK legislation', web: 'Web', vault: 'Vault',
};

export const SEARCH_STATUS: Record<ResearchSearchStatus, { label: string; tone: Tone }> = {
  pending: { label: 'Pending', tone: 'neutral' },
  running: { label: 'Searching', tone: 'accent' },
  done: { label: 'Done', tone: 'positive' },
  skipped: { label: 'Skipped', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'negative' },
};

export function errText(e: unknown, fallback = genericErrorText()): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '';
  try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return ''; }
}

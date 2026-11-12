'use client';
import { useTranslations } from 'next-intl';
import { formatDistanceToNowStrict } from 'date-fns';
import type { WatchRelevance } from '@edura/shared';
import { Badge } from '@/components/ui';

export function errMsg(e: unknown, fallback = 'Something went wrong'): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export function timeAgo(iso: string | null): string {
  if (!iso) return 'never';
  try {
    return formatDistanceToNowStrict(new Date(iso), { addSuffix: true });
  } catch {
    return '';
  }
}

export function shortDate(iso: string | null): string {
  if (!iso) return 'No date';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export const RELEVANCE_LABEL: Record<WatchRelevance, string> = { high: 'High', medium: 'Medium', low: 'Low' };

/** High red, medium amber, low grey (the Watch convention). */
export function RelevanceChip({ relevance }: { relevance: WatchRelevance }) {
  const t = useTranslations('watchL.shared');
  const tone = relevance === 'high' ? 'negative' : relevance === 'medium' ? 'caution' : 'neutral';
  return <Badge variant="dot" tone={tone}>{t('relevance.' + relevance)}</Badge>;
}

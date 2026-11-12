'use client';
import { useTranslations } from 'next-intl';
import { formatDate, intlLocale } from '@/i18n/format';
import type { WatchRelevance } from '@edura/shared';
import { Badge } from '@/components/ui';
import { genericErrorText } from '@/lib/generic-error';

export function errMsg(e: unknown, fallback = genericErrorText()): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

/** The active UI locale (the <html lang> that next-intl sets), for helpers that are not hooks. */
function uiLocale(): string | undefined {
  return typeof document !== 'undefined' && document.documentElement.lang ? document.documentElement.lang : undefined;
}

const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 86400], ['month', 30 * 86400], ['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1],
];

/** "3 hours ago" in the UI language. Pass the translated word for "never" (shown when there is no date). */
export function timeAgo(iso: string | null, never = 'never'): string {
  if (!iso) return never;
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return '';
  const diff = (ms - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const [unit, secs] = RELATIVE_UNITS.find(([, s]) => abs >= s) ?? RELATIVE_UNITS[RELATIVE_UNITS.length - 1]!;
  return new Intl.RelativeTimeFormat(intlLocale(uiLocale()), { numeric: 'always' }).format(Math.round(diff / secs), unit);
}

export function shortDate(iso: string | null, noDate = 'No date'): string {
  if (!iso) return noDate;
  return formatDate(iso, uiLocale());
}

export const RELEVANCE_LABEL: Record<WatchRelevance, string> = { high: 'High', medium: 'Medium', low: 'Low' };

/** High red, medium amber, low grey (the Watch convention). */
export function RelevanceChip({ relevance }: { relevance: WatchRelevance }) {
  const t = useTranslations('watchL.shared');
  const tone = relevance === 'high' ? 'negative' : relevance === 'medium' ? 'caution' : 'neutral';
  return <Badge variant="dot" tone={tone}>{t('relevance.' + relevance)}</Badge>;
}

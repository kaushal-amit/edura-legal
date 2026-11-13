'use client';
// Phase 13 — V: the value block on the Insights overview (replaces the single minutes-per-action ROI card): hours saved
// and cost avoided from the workspace's per-activity assumptions, with the top activities and a link to the report.
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ValueSummaryDTO } from '@edura/shared';
import { Button, Card, Skeleton } from '@/components/ui';
import { money } from '@/components/insights/chart';
import { api } from '@/lib/api';
import { appLocale } from '@/lib/utils';

export const valueSummaryQuery = (days: number) => ({
  queryKey: ['insights', 'value', 'summary', days] as const,
  queryFn: () => api.get<ValueSummaryDTO>(`/insights/value?days=${days}`),
});

export function useValueSummary(days: number, enabled = true) {
  return useQuery({ ...valueSummaryQuery(days), enabled, placeholderData: keepPreviousData });
}

export function ValueOverviewCard({ days, onOpenReport }: { days: number; onOpenReport: () => void }) {
  const t = useTranslations('valueP13.overviewCard');
  const ta = useTranslations('valueP13.activities');
  const q = useValueSummary(days);
  if (!q.data) return <Skeleton className="h-56 rounded-lg" />;
  const v = q.data;
  const top = [...v.byActivity].filter((a) => a.count > 0).sort((a, b) => b.hours - a.hours).slice(0, 5);
  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-lg leading-tight">{t('title')}</h2>
          <p className="mt-1 max-w-xl text-ui text-fg-muted">{t('intro')}</p>
        </div>
        <div className="text-right">
          <div className="text-3xl font-medium leading-none tracking-tight tabular-nums">{v.hoursSaved.toLocaleString(appLocale(), { maximumFractionDigits: 1 })} h</div>
          <div className="mt-1 text-xs text-fg-subtle">
            {v.costAvoided === null ? t('notCosted', { days: v.days }) : t('costAvoided', { value: money(v.costAvoided, v.currency), days: v.days })}
          </div>
        </div>
      </div>
      {top.length === 0 ? (
        <p className="text-ui text-fg-subtle">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {top.map((a) => (
            <li key={a.activity} className="flex items-center justify-between gap-3 text-ui">
              <span className="min-w-0 truncate">{ta(a.activity)}</span>
              <span className="shrink-0 tabular-nums text-fg-muted">{t('row', { count: a.count, minutes: a.minutes, hours: a.hours.toLocaleString(appLocale(), { maximumFractionDigits: 1 }) })}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <span className="text-2xs text-fg-subtle">{v.configured ? t('estimate') : t('defaults')}</span>
        <Button variant="secondary" size="sm" onClick={onOpenReport}>{t('openReport')}<ArrowRight className="h-4 w-4" /></Button>
      </div>
    </Card>
  );
}

'use client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Sparkles } from 'lucide-react';
import type { BenchmarkDTO, BenchmarkVerdict } from '@edura/shared';
import { Badge } from '@/components/ui';
import { axisTick, tooltipStyle } from '@/components/insights/chart';
import { cn } from '@/lib/utils';

const VERDICT_TONE: Record<BenchmarkVerdict, 'positive' | 'caution' | 'negative' | 'neutral'> = {
  precedent: 'positive', push_back: 'caution', escalate: 'negative', no_data: 'neutral',
};

const when = (iso: string) => {
  try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return ''; }
};

/**
 * Precedent for one finding: how many executed deals in the workspace handled the same term, the latest of
 * them, and how the values are spread. AI-assessed: the counts are shown so the reviewer can check them.
 */
export function BenchmarkPanel({ benchmark }: { benchmark: BenchmarkDTO }) {
  const t = useTranslations('contracts.benchmark');
  const { deals, verdict, verdictLabel, topicLabel, currentValueLabel, examples, distribution } = benchmark;
  const noDeals = deals.total === 0;
  const sentence = (() => {
    if (!benchmark.topic) return t('notCompared');
    if (noDeals) return t('noDeal', { topic: topicLabel?.toLowerCase() ?? t('comparable') });
    if (!currentValueLabel) return t('noValue', { total: deals.total });
    if (deals.matching === 0) return t('noneAccepted', { value: currentValueLabel, total: deals.total });
    return t('someAccepted', { matching: deals.matching, total: deals.total, value: currentValueLabel, recent: deals.matchingLast12Months, recentTotal: deals.totalLast12Months });
  })();

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface p-4 shadow-card" data-testid="benchmark-panel">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge variant="dot" tone={VERDICT_TONE[verdict]} className="text-fg">{verdictLabel}</Badge>
        {topicLabel && <span className="text-xs text-fg-subtle">{topicLabel}</span>}
        <span className="ml-auto inline-flex items-center gap-1 text-2xs text-fg-subtle" title={t('aiAssessedTitle')}>
          <Sparkles className="h-3 w-3" aria-hidden />{t('aiAssessed')}
        </span>
      </div>
      <p className="text-ui leading-relaxed text-fg">{sentence}</p>

      {!noDeals && distribution.length > 0 && (
        <div className="h-28 w-full" role="img" aria-label={t('chartLabel', { topic: topicLabel ?? t('term'), items: distribution.map((d) => `${d.valueLabel} ${d.count}`).join(', ') })}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={distribution} layout="vertical" margin={{ top: 4, right: 16, left: 4, bottom: 0 }}>
              <XAxis type="number" allowDecimals={false} tick={axisTick} tickLine={false} axisLine={false} />
              <YAxis type="category" dataKey="valueLabel" width={120} tick={axisTick} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-2)' }} formatter={(v) => [t('dealsCount', { count: Number(v) }), t('executed')]} />
              <Bar dataKey="count" radius={[0, 3, 3, 0]}>
                {distribution.map((d) => (
                  <Cell key={d.valueKey} fill={d.current ? 'var(--accent)' : 'var(--fg-subtle)'} fillOpacity={d.current ? 1 : 0.45} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {examples.length > 0 && (
        <div>
          <h4 className="eyebrow mb-1.5">{t('latestDeals', { count: examples.length })}</h4>
          <ul className="divide-y divide-border rounded-md border border-border">
            {examples.map((e) => (
              <li key={`${e.contractId}`} className="px-3 py-2 text-ui">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <Link href={`/contracts/${e.contractId}`} className="font-medium text-fg hover:text-accent hover:underline">{e.contractTitle}</Link>
                  {e.counterparty && <span className="text-fg-muted">{t('withParty', { name: e.counterparty })}</span>}
                  <span className="text-xs text-fg-subtle">{t('signed', { date: when(e.executedAt) })}</span>
                  {e.valueLabel && <span className={cn('text-xs', e.matches ? 'font-medium text-positive' : 'text-fg-muted')}>{e.matches ? t('valueSame', { value: e.valueLabel }) : e.valueLabel}</span>}
                </div>
                {e.clauseExcerpt && (
                  <details className="mt-1 text-xs text-fg-muted">
                    <summary className="cursor-pointer">{t('clauseAsSigned')}</summary>
                    <p className="mt-1.5 border-l-2 border-border-strong pl-3 font-serif text-ui leading-relaxed text-fg">{e.clauseExcerpt}</p>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-2xs leading-relaxed text-fg-subtle">{benchmark.note}</p>
    </div>
  );
}

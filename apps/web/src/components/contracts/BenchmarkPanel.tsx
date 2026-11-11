'use client';
import Link from 'next/link';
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
  const { deals, verdict, verdictLabel, topicLabel, currentValueLabel, examples, distribution } = benchmark;
  const noDeals = deals.total === 0;
  const sentence = (() => {
    if (!benchmark.topic) return 'This term is not compared across deals yet.';
    if (noDeals) return `No executed deal with a ${topicLabel?.toLowerCase() ?? 'comparable'} term yet.`;
    if (!currentValueLabel) return `${deals.total} executed deal${deals.total === 1 ? '' : 's'} have this term; the clause does not state a value to compare.`;
    if (deals.matching === 0) return `No executed deal accepted ${currentValueLabel}. ${deals.total} executed deal${deals.total === 1 ? '' : 's'} have this term.`;
    return `${deals.matching} of ${deals.total} executed deal${deals.total === 1 ? '' : 's'} accepted ${currentValueLabel}; `
      + `${deals.matchingLast12Months} of ${deals.totalLast12Months} in the last 12 months.`;
  })();

  return (
    <div className="space-y-3" data-testid="benchmark-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={VERDICT_TONE[verdict]}>{verdictLabel}</Badge>
        {topicLabel && <span className="text-xs text-fg-muted">{topicLabel}</span>}
        <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-fg-subtle" title="The verdict is an AI reading of the executed deals listed below">
          <Sparkles className="h-3 w-3" aria-hidden />AI-assessed
        </span>
      </div>
      <p className="text-[13px] leading-relaxed">{sentence}</p>

      {!noDeals && distribution.length > 0 && (
        <div className="h-28 w-full" role="img" aria-label={`Executed deals by ${topicLabel ?? 'term'}: ${distribution.map((d) => `${d.valueLabel} ${d.count}`).join(', ')}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={distribution} layout="vertical" margin={{ top: 4, right: 16, left: 4, bottom: 0 }}>
              <XAxis type="number" allowDecimals={false} tick={axisTick} tickLine={false} axisLine={false} />
              <YAxis type="category" dataKey="valueLabel" width={120} tick={axisTick} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-2)' }} formatter={(v) => [`${v} deal${Number(v) === 1 ? '' : 's'}`, 'Executed']} />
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
          <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Latest executed deals ({examples.length} shown)</h4>
          <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
            {examples.map((e) => (
              <li key={`${e.contractId}`} className="px-3 py-2 text-[13px]">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <Link href={`/contracts/${e.contractId}`} className="font-medium text-accent hover:underline">{e.contractTitle}</Link>
                  {e.counterparty && <span className="text-fg-muted">with {e.counterparty}</span>}
                  <span className="text-xs text-fg-subtle">signed {when(e.executedAt)}</span>
                  {e.valueLabel && <span className={cn('text-xs', e.matches ? 'font-medium text-positive' : 'text-fg-muted')}>{e.valueLabel}{e.matches ? ' (same)' : ''}</span>}
                </div>
                {e.clauseExcerpt && (
                  <details className="mt-1 text-xs text-fg-muted">
                    <summary className="cursor-pointer">Clause as signed</summary>
                    <p className="mt-1 font-serif leading-relaxed">{e.clauseExcerpt}</p>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-fg-subtle">{benchmark.note}</p>
    </div>
  );
}

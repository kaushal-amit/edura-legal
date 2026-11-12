'use client';
// Phase 8 — M: cost by matter and client-matter, breakdowns by SCIM profile attribute, and the "features not enabled yet"
// recommendations panel. Used in Insights and in Settings → Usage (admins only; the API is admin-only).
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { COST_BREAKDOWN_DIMENSIONS, type CostBreakdownDTO, type CostBreakdownDimension, type FeatureRecommendationsDTO, type MatterCostReportDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Card, Select, Skeleton } from '@/components/ui';

const usd = (n: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: n < 10 ? 4 : 2 }).format(n);
const num = new Intl.NumberFormat();

export function MatterCostPanel({ days = 30 }: { days?: number }) {
  const tr = useTranslations('costP8');
  const q = useQuery({ queryKey: ['cost', 'matters', days], queryFn: () => api.get<MatterCostReportDTO>(`/cost/matters?days=${days}`) });
  return (
    <section aria-labelledby="cost-matter-heading">
      <h2 id="cost-matter-heading" className="mb-2 text-[13px] font-medium">{tr('byMatter')}</h2>
      <Card className="overflow-x-auto p-0">
        {q.isLoading && <Skeleton className="h-32 rounded-lg" />}
        {q.isError && <p className="p-4 text-[13px] text-danger">{errorMessage(q.error)}</p>}
        {q.data && (
          <table className="w-full text-[13px]">
            <caption className="sr-only">{tr('byMatter')}</caption>
            <thead className="text-left text-[11px] uppercase tracking-wide text-fg-subtle">
              <tr><th className="px-4 py-2 font-medium">{tr('matter')}</th><th className="px-4 py-2 text-right font-medium">{tr('calls')}</th><th className="px-4 py-2 text-right font-medium">{tr('tokens')}</th><th className="px-4 py-2 text-right font-medium">{tr('cost')}</th></tr>
            </thead>
            <tbody>
              {q.data.rows.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-fg-subtle">{tr('none')}</td></tr>}
              {q.data.rows.map((r) => (
                <tr key={`${r.matterId}:${r.clientMatterId}`} className="border-t border-border">
                  <td className="px-4 py-2">{r.matterId ? <Link href={`/matters/${r.matterId}`} className="hover:underline">{r.label}</Link> : r.label}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{num.format(r.calls)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{num.format(r.inputTokens + r.outputTokens)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{usd(r.costUsd)}</td>
                </tr>
              ))}
            </tbody>
            {q.data.rows.length > 0 && (
              <tfoot className="border-t border-border text-[12px] text-fg-muted">
                <tr><td className="px-4 py-2" colSpan={4}>{tr('attributed', { attributed: usd(q.data.attributedCostUsd), unattributed: usd(q.data.unattributedCostUsd) })}</td></tr>
              </tfoot>
            )}
          </table>
        )}
      </Card>
      {q.data && q.data.byClientMatter.length > 0 && (
        <Card className="mt-3 overflow-x-auto p-0">
          <table className="w-full text-[13px]">
            <caption className="sr-only">{tr('byClientMatter')}</caption>
            <thead className="text-left text-[11px] uppercase tracking-wide text-fg-subtle"><tr><th className="px-4 py-2 font-medium">{tr('byClientMatter')}</th><th className="px-4 py-2 text-right font-medium">{tr('calls')}</th><th className="px-4 py-2 text-right font-medium">{tr('cost')}</th></tr></thead>
            <tbody>
              {q.data.byClientMatter.map((r) => (
                <tr key={r.clientMatterId} className="border-t border-border"><td className="px-4 py-2">{r.label}</td><td className="px-4 py-2 text-right tabular-nums">{num.format(r.calls)}</td><td className="px-4 py-2 text-right tabular-nums">{usd(r.costUsd)}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </section>
  );
}

export function ProfileBreakdownPanel({ days = 30 }: { days?: number }) {
  const tr = useTranslations('costP8');
  const [by, setBy] = useState<CostBreakdownDimension>('practiceArea');
  const q = useQuery({ queryKey: ['cost', 'breakdown', by, days], queryFn: () => api.get<CostBreakdownDTO>(`/cost/breakdown?by=${by}&days=${days}`) });
  return (
    <section aria-labelledby="cost-breakdown-heading">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id="cost-breakdown-heading" className="text-[13px] font-medium">{tr('breakdown')}</h2>
        <Select aria-label={tr('breakdownBy')} value={by} onChange={(e) => setBy(e.target.value as CostBreakdownDimension)} className="w-44">
          {COST_BREAKDOWN_DIMENSIONS.map((d) => <option key={d} value={d}>{tr(`dim.${d}`)}</option>)}
        </Select>
      </div>
      <Card className="overflow-x-auto p-0">
        {q.isLoading && <Skeleton className="h-24 rounded-lg" />}
        {q.data && (
          <table className="w-full text-[13px]">
            <thead className="text-left text-[11px] uppercase tracking-wide text-fg-subtle"><tr><th className="px-4 py-2 font-medium">{tr(`dim.${by}`)}</th><th className="px-4 py-2 text-right font-medium">{tr('members')}</th><th className="px-4 py-2 text-right font-medium">{tr('calls')}</th><th className="px-4 py-2 text-right font-medium">{tr('cost')}</th></tr></thead>
            <tbody>
              {q.data.rows.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-fg-subtle">{tr('none')}</td></tr>}
              {q.data.rows.map((r) => (
                <tr key={r.key} className="border-t border-border"><td className="px-4 py-2">{r.key}</td><td className="px-4 py-2 text-right tabular-nums">{r.users}</td><td className="px-4 py-2 text-right tabular-nums">{num.format(r.calls)}</td><td className="px-4 py-2 text-right tabular-nums">{usd(r.costUsd)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <p className="mt-1 text-[12px] text-fg-subtle">{tr('breakdownHelp')}</p>
    </section>
  );
}

export function RecommendationsPanel() {
  const tr = useTranslations('costP8');
  const q = useQuery({ queryKey: ['cost', 'recommendations'], queryFn: () => api.get<FeatureRecommendationsDTO>('/cost/recommendations') });
  if (q.isLoading || !q.data || q.data.items.length === 0) return null;
  return (
    <section aria-labelledby="cost-reco-heading">
      <h2 id="cost-reco-heading" className="mb-2 text-[13px] font-medium">{tr('recommendations')}</h2>
      <Card className="divide-y divide-border">
        {q.data.items.map((r) => (
          <div key={r.key} className="flex items-start justify-between gap-4 px-4 py-3">
            <div>
              <div className="text-[13px] font-medium">{r.label}</div>
              <p className="text-[12px] text-fg-muted">{r.description} {r.reason}</p>
            </div>
            <Link href={r.settingsPath} className="shrink-0 text-[13px] text-accent hover:underline">{tr('setUp')}</Link>
          </div>
        ))}
      </Card>
    </section>
  );
}

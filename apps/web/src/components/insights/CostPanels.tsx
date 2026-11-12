'use client';
// Phase 8 — M: cost by matter and client-matter, breakdowns by SCIM profile attribute, and the "features not enabled yet"
// recommendations panel. Used in Insights and in Settings → Usage (admins only; the API is admin-only).
import { useState } from 'react';
import Link from 'next/link';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { COST_BREAKDOWN_DIMENSIONS, type CostBreakdownDTO, type CostBreakdownDimension, type FeatureRecommendationsDTO, type MatterCostReportDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { buttonVariants, Card, ErrorState, Select, Skeleton, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { SectionTitle } from './metrics';

const usd = (n: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: n < 10 ? 4 : 2 }).format(n);
const num = new Intl.NumberFormat();

export function MatterCostPanel({ days = 30 }: { days?: number }) {
  const tr = useTranslations('costP8');
  const q = useQuery({ queryKey: ['cost', 'matters', days], queryFn: () => api.get<MatterCostReportDTO>(`/cost/matters?days=${days}`), placeholderData: keepPreviousData });
  return (
    <section aria-labelledby="cost-matter-heading">
      <SectionTitle id="cost-matter-heading">{tr('byMatter')}</SectionTitle>
      {q.isLoading && <Skeleton className="h-32 rounded-lg" />}
      {q.isError && <Card><ErrorState compact description={errorMessage(q.error)} onRetry={() => q.refetch()} /></Card>}
      {q.data && (
        <TableContainer>
          <Table>
            <caption className="sr-only">{tr('byMatter')}</caption>
            <TableHeader>
              <TableRow><TableHead>{tr('matter')}</TableHead><TableHead numeric>{tr('calls')}</TableHead><TableHead numeric>{tr('tokens')}</TableHead><TableHead numeric>{tr('cost')}</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {q.data.rows.length === 0 && <TableRow><TableCell colSpan={4} className="py-6 text-center text-fg-subtle">{tr('none')}</TableCell></TableRow>}
              {q.data.rows.map((r) => (
                <TableRow key={`${r.matterId}:${r.clientMatterId}`}>
                  <TableCell truncate title={r.label}>{r.matterId ? <Link href={`/matters/${r.matterId}`} className="hover:underline">{r.label}</Link> : r.label}</TableCell>
                  <TableCell numeric>{num.format(r.calls)}</TableCell>
                  <TableCell numeric className="text-fg-muted">{num.format(r.inputTokens + r.outputTokens)}</TableCell>
                  <TableCell numeric>{usd(r.costUsd)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {q.data.rows.length > 0 && (
            <div className="border-t border-border bg-surface-raised px-4 py-2 text-xs text-fg-muted">
              {tr('attributed', { attributed: usd(q.data.attributedCostUsd), unattributed: usd(q.data.unattributedCostUsd) })}
            </div>
          )}
        </TableContainer>
      )}
      {q.data && q.data.byClientMatter.length > 0 && (
        <TableContainer className="mt-3">
          <Table>
            <caption className="sr-only">{tr('byClientMatter')}</caption>
            <TableHeader><TableRow><TableHead>{tr('byClientMatter')}</TableHead><TableHead numeric>{tr('calls')}</TableHead><TableHead numeric>{tr('cost')}</TableHead></TableRow></TableHeader>
            <TableBody>
              {q.data.byClientMatter.map((r) => (
                <TableRow key={r.clientMatterId}><TableCell truncate title={r.label}>{r.label}</TableCell><TableCell numeric>{num.format(r.calls)}</TableCell><TableCell numeric>{usd(r.costUsd)}</TableCell></TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </section>
  );
}

export function ProfileBreakdownPanel({ days = 30 }: { days?: number }) {
  const tr = useTranslations('costP8');
  const [by, setBy] = useState<CostBreakdownDimension>('practiceArea');
  const q = useQuery({ queryKey: ['cost', 'breakdown', by, days], queryFn: () => api.get<CostBreakdownDTO>(`/cost/breakdown?by=${by}&days=${days}`), placeholderData: keepPreviousData });
  return (
    <section aria-labelledby="cost-breakdown-heading">
      <SectionTitle
        id="cost-breakdown-heading"
        actions={
          <Select aria-label={tr('breakdownBy')} value={by} onChange={(e) => setBy(e.target.value as CostBreakdownDimension)} className="w-44">
            {COST_BREAKDOWN_DIMENSIONS.map((d) => <option key={d} value={d}>{tr(`dim.${d}`)}</option>)}
          </Select>
        }
      >{tr('breakdown')}</SectionTitle>
      {q.isLoading && <Skeleton className="h-24 rounded-lg" />}
      {q.isError && <Card><ErrorState compact description={errorMessage(q.error)} onRetry={() => q.refetch()} /></Card>}
      {q.data && (
        <TableContainer>
          <Table>
            <TableHeader><TableRow><TableHead>{tr(`dim.${by}`)}</TableHead><TableHead numeric>{tr('members')}</TableHead><TableHead numeric>{tr('calls')}</TableHead><TableHead numeric>{tr('cost')}</TableHead></TableRow></TableHeader>
            <TableBody>
              {q.data.rows.length === 0 && <TableRow><TableCell colSpan={4} className="py-6 text-center text-fg-subtle">{tr('none')}</TableCell></TableRow>}
              {q.data.rows.map((r) => (
                <TableRow key={r.key}><TableCell truncate title={r.key}>{r.key}</TableCell><TableCell numeric className="text-fg-muted">{r.users}</TableCell><TableCell numeric>{num.format(r.calls)}</TableCell><TableCell numeric>{usd(r.costUsd)}</TableCell></TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <p className="mt-2 text-xs text-fg-subtle">{tr('breakdownHelp')}</p>
    </section>
  );
}

export function RecommendationsPanel() {
  const tr = useTranslations('costP8');
  const q = useQuery({ queryKey: ['cost', 'recommendations'], queryFn: () => api.get<FeatureRecommendationsDTO>('/cost/recommendations') });
  if (q.isLoading || !q.data || q.data.items.length === 0) return null;
  return (
    <section aria-labelledby="cost-reco-heading">
      <SectionTitle id="cost-reco-heading">{tr('recommendations')}</SectionTitle>
      <Card className="divide-y divide-border">
        {q.data.items.map((r) => (
          <div key={r.key} className="flex items-start justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="text-ui font-medium">{r.label}</div>
              <p className="mt-0.5 text-xs text-fg-muted">{r.description} {r.reason}</p>
            </div>
            <Link href={r.settingsPath} className={buttonVariants({ variant: 'secondary', size: 'sm', className: 'shrink-0' })}>{tr('setUp')}</Link>
          </div>
        ))}
      </Card>
    </section>
  );
}

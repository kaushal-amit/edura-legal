'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { Sparkles } from 'lucide-react';
import type { PortfolioDTO, PortfolioDriftSeries } from '@edura/shared';
import { Badge, Card, EmptyState, Select } from '@/components/ui';
import { axisTick, tooltipStyle } from '@/components/insights/chart';
import { RiskBadge } from './shared';

const SEVERITY_COLORS = { deviates: 'var(--negative)', needs_review: 'var(--caution)', not_found: 'var(--fg-subtle)', aligned: 'var(--positive)' } as const;
const SEVERITY_NAME_KEYS = { deviates: 'deviates', needs_review: 'needsReview', not_found: 'notFound', aligned: 'aligned' } as const;
const MONTH = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y!, mo! - 1, 1)).toLocaleDateString(undefined, { month: 'short', year: '2-digit', timeZone: 'UTC' });
};
const when = (iso: string) => {
  try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return ''; }
};

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <Card className="px-4 py-3">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">{label}</div>
      <div className="mt-1 font-display text-2xl tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-fg-muted">{hint}</div>}
    </Card>
  );
}

function Section({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) {
  return (
    <section aria-labelledby={`s-${title.replace(/\W+/g, '-').toLowerCase()}`} className="space-y-3">
      <div>
        <h2 id={`s-${title.replace(/\W+/g, '-').toLowerCase()}`} className="font-display text-lg">{title}</h2>
        {note && <p className="text-xs text-fg-muted">{note}</p>}
      </div>
      {children}
    </section>
  );
}

/** Portfolio of everything the caller can access. Charts use recharts; each table has a text equivalent. */
export function PortfolioView({ data }: { data: PortfolioDTO }) {
  const tp = useTranslations('contracts.portfolioView');
  const ts = useTranslations('contracts.shared');
  const days = (n: number | null) => (n === null ? '–' : tp('days', { count: n }));
  const [topic, setTopic] = useState<string>(data.drift[0]?.topic ?? '');
  const drift: PortfolioDriftSeries | undefined = useMemo(() => data.drift.find((d) => d.topic === topic) ?? data.drift[0], [data.drift, topic]);
  const t = data.totals;
  const hasAny = t.contracts > 0;

  if (!hasAny) {
    return <EmptyState title={tp('emptyTitle')} description={tp('emptyDescription')} action={<Link href="/contracts" className="text-accent hover:underline">{tp('goToContracts')}</Link>} />;
  }

  const severityRows = data.riskBySeverity.map((r) => ({ name: tp(`severityNames.${r.severity}`), ...r }));
  const volumeRows = data.volume.map((v) => ({ ...v, label: MONTH(v.month) }));

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <Stat label={tp('contracts')} value={t.contracts} />
        <Stat label={tp('reviewed')} value={t.reviewed} />
        <Stat label={tp('signed')} value={t.signed} />
        <Stat label={tp('openFindings')} value={t.openReviewFindings} hint={tp('stillReviewing')} />
        <Stat label={tp('reviewTurnaround')} value={days(data.turnaround.createdToReviewedDays)} hint={tp('medianFromUpload', { count: data.turnaround.reviewedCount })} />
        <Stat label={tp('uploadToSignature')} value={days(data.turnaround.createdToSignedDays)} hint={tp('medianSigned', { count: data.turnaround.signedCount })} />
      </div>

      <div className="grid gap-8 xl:grid-cols-2">
        <Section title={tp('riskTitle')} note={tp('riskNote')}>
          <Card className="p-4">
            <div className="h-64 w-full" role="img" aria-label={tp('riskChartAria')}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={severityRows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--border)" />
                  <XAxis dataKey="name" tick={axisTick} tickLine={false} axisLine={false} />
                  <YAxis tick={axisTick} tickLine={false} axisLine={false} width={32} allowDecimals={false} />
                  <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-2)' }} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  {(Object.keys(SEVERITY_COLORS) as Array<keyof typeof SEVERITY_COLORS>).map((k) => (
                    <Bar key={k} dataKey={k} name={ts(`labels.${SEVERITY_NAME_KEYS[k]}`)} stackId="s" fill={SEVERITY_COLORS[k]} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </Section>

        <Section title={tp('volumeTitle')} note={tp('volumeNote')}>
          <Card className="p-4">
            <div className="h-64 w-full" role="img" aria-label={tp('volumeChartAria')}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={volumeRows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--border)" />
                  <XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} minTickGap={12} />
                  <YAxis tick={axisTick} tickLine={false} axisLine={false} width={32} allowDecimals={false} />
                  <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--surface-2)' }} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="created" name={tp('created')} fill="var(--fg-subtle)" />
                  <Bar dataKey="reviewed" name={tp('reviewed')} fill="var(--accent)" />
                  <Bar dataKey="signed" name={tp('signed')} fill="var(--positive)" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </Section>
      </div>

      <Section title={tp('counterpartiesTitle')} note={tp('counterpartiesNote')}>
        {data.counterparties.length ? (
          <div className="overflow-x-auto rounded-[var(--radius)] border border-border">
            <table className="w-full min-w-[560px] text-left text-[13px]">
              <thead className="bg-surface-2 text-xs text-fg-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">{tp('colCounterparty')}</th>
                  <th className="px-3 py-2 text-right font-medium">{tp('contracts')}</th>
                  <th className="px-3 py-2 text-right font-medium">{ts('labels.deviates')}</th>
                  <th className="px-3 py-2 text-right font-medium">{ts('labels.needsReview')}</th>
                  <th className="px-3 py-2 font-medium">{tp('colHighestRisk')}</th>
                  <th className="px-3 py-2 font-medium">{tp('colLastUpdate')}</th>
                </tr>
              </thead>
              <tbody>
                {data.counterparties.map((c) => (
                  <tr key={c.counterparty} className="border-t border-border">
                    <td className="px-3 py-2">{c.counterparty}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{c.contracts}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{c.deviates}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{c.needsReview}</td>
                    <td className="px-3 py-2">{c.highestRisk ? <RiskBadge risk={c.highestRisk} /> : <span className="text-fg-subtle">–</span>}</td>
                    <td className="px-3 py-2 text-fg-muted">{when(c.latestUpdate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-fg-muted">{tp('noCounterparties')}</p>}
      </Section>

      <div className="grid gap-8 xl:grid-cols-2">
        <Section title={tp('negotiatedTitle')} note={tp('negotiatedNote')}>
          {data.mostNegotiated.length ? (
            <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
              {data.mostNegotiated.map((r) => (
                <li key={r.ruleTitle} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]">
                  <span className="mr-auto font-medium">{r.ruleTitle}</span>
                  <span className="text-xs text-fg-muted">{tp('contractsCount', { count: r.contracts })}</span>
                  <span className="text-xs text-fg-muted">{tp('redlinesAccepted', { count: r.redlinesAccepted })}</span>
                  <span className="text-xs text-fg-muted">{tp('redlinesRejected', { count: r.redlinesRejected })}</span>
                  <span className="text-xs text-fg-muted">{tp('redlinesEdited', { count: r.redlinesEdited })}</span>
                  <span className="text-xs text-fg-muted">{tp('labelChanges', { count: r.labelChanges })}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-fg-muted">{tp('noNegotiation')}</p>}
        </Section>

        <Section title={tp('driftTitle')} note={tp('driftNote')}>
          {data.drift.length ? (
            <Card className="space-y-3 p-4">
              <Select aria-label={tp('term')} value={drift?.topic ?? ''} onChange={(e) => setTopic(e.target.value)} className="w-56">
                {data.drift.map((d) => <option key={d.topic} value={d.topic}>{d.label}</option>)}
              </Select>
              <div className="h-56 w-full" role="img" aria-label={tp('byQuarter', { label: drift?.label ?? tp('term') })}>
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={drift?.series ?? []} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--border)" />
                    <XAxis dataKey="period" tick={axisTick} tickLine={false} axisLine={false} />
                    <YAxis tick={axisTick} tickLine={false} axisLine={false} width={40} />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v, _n, p) => [`${v} ${drift?.unit ?? ''}`.trim(), tp('dealsParen', { count: (p as { payload?: { deals?: number } }).payload?.deals ?? 0 })]} />
                    <Line type="monotone" dataKey="value" name={drift?.label} stroke="var(--accent)" strokeWidth={2} dot />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <p className="text-xs text-fg-muted">{tp('unitNote', { unit: drift?.unit || tp('asStated') })}</p>
            </Card>
          ) : <p className="text-sm text-fg-muted">{tp('noDrift')}</p>}
        </Section>
      </div>

      <Section title={tp('renewalsTitle')} note={tp('renewalsNote')}>
        {data.renewals.length ? (
          <ul className="divide-y divide-border rounded-[var(--radius)] border border-border">
            {data.renewals.map((r) => (
              <li key={r.obligationId} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]">
                <span className="w-28 shrink-0 tabular-nums">{when(`${r.dueDate}T00:00:00Z`)}</span>
                <span className={r.daysUntil < 0 ? 'w-20 shrink-0 text-negative' : r.daysUntil <= 30 ? 'w-20 shrink-0 text-caution' : 'w-20 shrink-0 text-fg-muted'}>
                  {r.daysUntil < 0 ? tp('overdue', { days: -r.daysUntil }) : tp('inDays', { days: r.daysUntil })}
                </span>
                <div className="min-w-0 flex-1">
                  <Link href={`/contracts/${r.contractId}?tab=obligations`} className="font-medium text-accent hover:underline">{r.contractTitle}</Link>
                  <div className="text-fg-muted">{r.party ? `${r.party}: ` : ''}{r.description}</div>
                </div>
                <Badge>{r.category}</Badge>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-fg-muted">{tp('noRenewals')}</p>}
      </Section>

      <p className="flex items-start gap-2 rounded-[var(--radius)] bg-surface-2 px-4 py-3 text-xs leading-relaxed text-fg-muted">
        <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        <span>{data.note}</span>
      </p>
    </div>
  );
}

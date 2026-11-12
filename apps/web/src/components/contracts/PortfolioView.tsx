'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { FileSignature, Sparkles } from 'lucide-react';
import type { PortfolioDTO, PortfolioDriftSeries } from '@edura/shared';
import {
  Badge, buttonVariants, Card, EmptyState, Notice, Select, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow,
} from '@/components/ui';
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
    <Card className="flex flex-col p-4">
      <div className="eyebrow truncate" title={label}>{label}</div>
      <div className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-fg">{value}</div>
      {hint && <div className="mt-1 text-xs text-fg-subtle">{hint}</div>}
    </Card>
  );
}

function Section({ title, children, note }: { title: string; children: React.ReactNode; note?: string }) {
  return (
    <section aria-labelledby={`s-${title.replace(/\W+/g, '-').toLowerCase()}`} className="min-w-0 space-y-3">
      <div>
        <h2 id={`s-${title.replace(/\W+/g, '-').toLowerCase()}`} className="font-display text-xl text-fg">{title}</h2>
        {note && <p className="mt-1 text-ui text-fg-muted">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function EmptyCard({ text }: { text: string }) {
  return <p className="rounded-lg border border-dashed border-border-strong px-4 py-6 text-center text-ui text-fg-muted">{text}</p>;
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
    return <EmptyState icon={<FileSignature />} title={tp('emptyTitle')} description={tp('emptyDescription')} action={<Link href="/contracts" className={buttonVariants({ variant: 'secondary' })}>{tp('goToContracts')}</Link>} />;
  }

  const severityRows = data.riskBySeverity.map((r) => ({ name: tp(`severityNames.${r.severity}`), ...r }));
  const volumeRows = data.volume.map((v) => ({ ...v, label: MONTH(v.month) }));

  return (
    <div className="space-y-10">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
        <Stat label={tp('contracts')} value={t.contracts} />
        <Stat label={tp('reviewed')} value={t.reviewed} />
        <Stat label={tp('signed')} value={t.signed} />
        <Stat label={tp('openFindings')} value={t.openReviewFindings} hint={tp('stillReviewing')} />
        <Stat label={tp('reviewTurnaround')} value={days(data.turnaround.createdToReviewedDays)} hint={tp('medianFromUpload', { count: data.turnaround.reviewedCount })} />
        <Stat label={tp('uploadToSignature')} value={days(data.turnaround.createdToSignedDays)} hint={tp('medianSigned', { count: data.turnaround.signedCount })} />
      </div>

      <div className="grid gap-10 xl:grid-cols-2 xl:gap-6">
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
          <TableContainer className="max-h-[60vh]">
            <Table className="min-w-[560px]">
              <TableHeader>
                <TableRow>
                  <TableHead>{tp('colCounterparty')}</TableHead>
                  <TableHead numeric>{tp('contracts')}</TableHead>
                  <TableHead numeric>{ts('labels.deviates')}</TableHead>
                  <TableHead numeric>{ts('labels.needsReview')}</TableHead>
                  <TableHead>{tp('colHighestRisk')}</TableHead>
                  <TableHead numeric>{tp('colLastUpdate')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.counterparties.map((c) => (
                  <TableRow key={c.counterparty}>
                    <TableCell truncate title={c.counterparty} className="font-medium">{c.counterparty}</TableCell>
                    <TableCell numeric>{c.contracts}</TableCell>
                    <TableCell numeric>{c.deviates}</TableCell>
                    <TableCell numeric>{c.needsReview}</TableCell>
                    <TableCell>{c.highestRisk ? <RiskBadge risk={c.highestRisk} /> : <span className="text-fg-subtle">–</span>}</TableCell>
                    <TableCell numeric className="whitespace-nowrap text-fg-muted">{when(c.latestUpdate)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        ) : <EmptyCard text={tp('noCounterparties')} />}
      </Section>

      <div className="grid gap-10 xl:grid-cols-2 xl:gap-6">
        <Section title={tp('negotiatedTitle')} note={tp('negotiatedNote')}>
          {data.mostNegotiated.length ? (
            <ul className="divide-y divide-border rounded-lg border border-border bg-surface shadow-card">
              {data.mostNegotiated.map((r) => (
                <li key={r.ruleTitle} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-ui">
                  <span className="mr-auto font-medium text-fg">{r.ruleTitle}</span>
                  <span className="text-xs text-fg-muted">{tp('contractsCount', { count: r.contracts })}</span>
                  <span className="text-xs text-fg-muted">{tp('redlinesAccepted', { count: r.redlinesAccepted })}</span>
                  <span className="text-xs text-fg-muted">{tp('redlinesRejected', { count: r.redlinesRejected })}</span>
                  <span className="text-xs text-fg-muted">{tp('redlinesEdited', { count: r.redlinesEdited })}</span>
                  <span className="text-xs text-fg-muted">{tp('labelChanges', { count: r.labelChanges })}</span>
                </li>
              ))}
            </ul>
          ) : <EmptyCard text={tp('noNegotiation')} />}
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
          ) : <EmptyCard text={tp('noDrift')} />}
        </Section>
      </div>

      <Section title={tp('renewalsTitle')} note={tp('renewalsNote')}>
        {data.renewals.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface shadow-card">
            {data.renewals.map((r) => (
              <li key={r.obligationId} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-4 py-3 text-ui">
                <span className="w-28 shrink-0 tabular-nums text-fg">{when(`${r.dueDate}T00:00:00Z`)}</span>
                <Badge variant="dot" tone={r.daysUntil < 0 ? 'negative' : r.daysUntil <= 30 ? 'caution' : 'neutral'} className="w-24 shrink-0 pt-0.5">
                  {r.daysUntil < 0 ? tp('overdue', { days: -r.daysUntil }) : tp('inDays', { days: r.daysUntil })}
                </Badge>
                <div className="min-w-0 flex-1 basis-60">
                  <Link href={`/contracts/${r.contractId}?tab=obligations`} className="font-medium text-fg hover:text-accent hover:underline">{r.contractTitle}</Link>
                  <div className="text-fg-muted">{r.party ? `${r.party}: ` : ''}{r.description}</div>
                </div>
                <span className="text-xs text-fg-subtle">{r.category}</span>
              </li>
            ))}
          </ul>
        ) : <EmptyCard text={tp('noRenewals')} />}
      </Section>

      <Notice tone="neutral" icon={<Sparkles className="h-4 w-4" />}>{data.note}</Notice>
    </div>
  );
}

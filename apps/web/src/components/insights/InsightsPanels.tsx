'use client';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Send, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  DEFAULT_ROI_SETTINGS, type InsightFeature, type InsightsAskDTO, type InsightsGroupRowDTO, type InsightsOverviewDTO,
  type InsightsUserRowDTO, type RoiSettings, type ValueSummaryDTO,
} from '@edura/shared';
import { Badge, Button, Card, EmptyState, Input, Skeleton, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { MetricCard, SectionTitle } from './metrics';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { appLocale, cn } from '@/lib/utils';
import { compact, money, SERIES_COLORS } from './chart';
import { LazySeriesChart } from './LazySeriesChart';

// ───────── KPI tiles ─────────

/** Phase 13 — V: `value` (per-activity assumptions) replaces the overview's single minutes-per-action ROI when given. */
export function KpiTiles({ overview, value }: { overview: InsightsOverviewDTO; value?: ValueSummaryDTO }) {
  const tn = useTranslations('insights.panels');
  const k = overview.kpis;
  const bedrock = useMe().data?.llmProvider === 'bedrock';
  const tv = useTranslations('valueP13.overviewCard');
  // Value comes first (from the per-activity assumptions, prefilled with defaults), then usage, then cost.
  const hours = value
    ? {
      label: tn('hoursSaved'), value: `${value.hoursSaved.toLocaleString(appLocale(), { maximumFractionDigits: 1 })} h`,
      hint: !value.configured ? tv('defaultsShort') : value.costAvoided === null ? tn('dayWindow', { days: value.days }) : tn('atYourRate', { value: money(value.costAvoided, value.currency) }),
    }
    : { label: tn('hoursSaved'), value: `${overview.roi.hoursSaved.toLocaleString(appLocale(), { maximumFractionDigits: 1 })} h`, hint: overview.roi.configured ? tn('atYourRate', { value: money(overview.roi.value, overview.roi.currency) }) : tv('defaultsShort') };
  const tiles: { label: string; value: string; exact?: string; hint?: string }[] = [
    hours,
    { label: tn('activeToday'), value: compact.format(k.dau), exact: k.dau.toLocaleString(appLocale()), hint: tn('activeHint', { wau: k.wau, mau: k.mau }) },
    { label: tn('activeInPeriod'), value: compact.format(k.activeUsers), exact: k.activeUsers.toLocaleString(appLocale()), hint: tn('dayWindow', { days: overview.days }) },
    { label: tn('featureActions'), value: compact.format(k.featureActions), exact: k.featureActions.toLocaleString(appLocale()), hint: tn('featureActionsHint') },
    { label: tn('llmCalls'), value: compact.format(k.llmCalls), exact: k.llmCalls.toLocaleString(appLocale()), hint: tn('tokens', { count: compact.format(k.inputTokens + k.outputTokens) }) },
    { label: tn('estimatedCost'), value: money(k.estimatedCost), hint: tn(bedrock ? 'listPriceEstimateBedrock' : 'listPriceEstimate') },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-3 2xl:grid-cols-6">
      {tiles.map((t) => <MetricCard key={t.label} label={t.label} value={t.value} title={t.exact} hint={t.hint} />)}
    </div>
  );
}

// ───────── Tables ─────────

export function UsersTable({ rows, loading }: { rows: InsightsUserRowDTO[] | undefined; loading: boolean }) {
  const tn = useTranslations('insights.panels');
  if (loading) return <Skeleton className="h-64 rounded-lg" />;
  if (!rows || rows.length === 0) return <Card><EmptyState compact title={tn('noMemberActivity')} /></Card>;
  return (
    <TableContainer>
      <Table className="min-w-[560px]">
        <TableHeader>
          <TableRow>
            <TableHead>{tn('colMember')}</TableHead><TableHead numeric>{tn('colActions')}</TableHead><TableHead numeric>{tn('colAiCalls')}</TableHead>
            <TableHead numeric>{tn('colTokens')}</TableHead><TableHead numeric>{tn('colEstCost')}</TableHead><TableHead numeric>{tn('colLastActive')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.userId}>
              <TableCell><div className="truncate font-medium" title={r.name}>{r.name}</div><div className="truncate text-xs text-fg-subtle" title={r.email}>{r.email}</div></TableCell>
              <TableCell numeric>{r.actions.toLocaleString(appLocale())}</TableCell>
              <TableCell numeric>{r.llmCalls.toLocaleString(appLocale())}</TableCell>
              <TableCell numeric className="text-fg-muted">{compact.format(r.tokens)}</TableCell>
              <TableCell numeric className="text-fg-muted">{money(r.estimatedCost)}</TableCell>
              <TableCell numeric className="whitespace-nowrap text-fg-muted">{r.lastActiveAt ? new Date(r.lastActiveAt).toLocaleDateString() : '—'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

export function GroupsTable({ rows, loading }: { rows: InsightsGroupRowDTO[] | undefined; loading: boolean }) {
  const tn = useTranslations('insights.panels');
  if (loading) return <Skeleton className="h-64 rounded-lg" />;
  if (!rows || rows.length === 0) {
    return (
      <Card>
        <EmptyState compact title={tn('noGroups')} description={tn('noGroupsDescription')} />
      </Card>
    );
  }
  return (
    <TableContainer>
      <Table className="min-w-[520px]">
        <TableHeader>
          <TableRow>
            <TableHead>{tn('colGroup')}</TableHead><TableHead numeric>{tn('colMembers')}</TableHead><TableHead numeric>{tn('colActive')}</TableHead>
            <TableHead numeric>{tn('colActions')}</TableHead><TableHead numeric>{tn('colAiCalls')}</TableHead><TableHead numeric>{tn('colEstCost')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.groupId}>
              <TableCell truncate title={r.name} className="font-medium">{r.name}</TableCell>
              <TableCell numeric className="text-fg-muted">{r.members}</TableCell>
              <TableCell numeric>{r.activeMembers}</TableCell>
              <TableCell numeric>{r.actions.toLocaleString(appLocale())}</TableCell>
              <TableCell numeric className="text-fg-muted">{r.llmCalls.toLocaleString(appLocale())}</TableCell>
              <TableCell numeric className="text-fg-muted">{money(r.estimatedCost)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

export function ModelTable({ overview }: { overview: InsightsOverviewDTO }) {
  const tn = useTranslations('insights.panels');
  const rows = overview.byModel;
  return (
    <section aria-labelledby="model-usage-heading">
      <SectionTitle id="model-usage-heading">{tn('modelUsage')}</SectionTitle>
      {rows.length === 0 ? (
        <Card><EmptyState compact title={tn('noModelCalls')} /></Card>
      ) : (
        <TableContainer>
          <Table className="min-w-[480px]">
            <TableHeader>
              <TableRow>
                <TableHead>{tn('colModel')}</TableHead><TableHead>{tn('colTier')}</TableHead><TableHead numeric>{tn('colCalls')}</TableHead>
                <TableHead numeric>{tn('colInput')}</TableHead><TableHead numeric>{tn('colOutput')}</TableHead><TableHead numeric>{tn('colEstCost')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.model}>
                  <TableCell truncate title={r.model} className="font-mono text-xs">{r.model}</TableCell>
                  <TableCell><Badge variant="outline">{r.tier}</Badge></TableCell>
                  <TableCell numeric>{r.calls.toLocaleString(appLocale())}</TableCell>
                  <TableCell numeric className="text-fg-muted">{compact.format(r.inputTokens)}</TableCell>
                  <TableCell numeric className="text-fg-muted">{compact.format(r.outputTokens)}</TableCell>
                  <TableCell numeric className="text-fg-muted">{money(r.estimatedCost)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </section>
  );
}

// ───────── ROI ─────────

const FEATURE_KEYS = ['assist', 'grid', 'workflow', 'agent', 'contract', 'matter', 'watch'] as const satisfies readonly InsightFeature[];
// Mirrors RoiSettingsSchema; numbers come from text inputs, so they are coerced.
const minutes = z.coerce.number().min(0).max(600);
const roiSchema = z.object({
  hourlyRate: z.coerce.number().min(0).max(100_000),
  currency: z.string().trim().toUpperCase().length(3),
  minutesPerAction: z.object({ assist: minutes, grid: minutes, workflow: minutes, agent: minutes, contract: minutes, matter: minutes, watch: minutes }),
});

export function RoiCard({ settings, overview }: { settings: RoiSettings | undefined; overview: InsightsOverviewDTO }) {
  const tn = useTranslations('insights.panels');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(roiSchema, { defaultValues: DEFAULT_ROI_SETTINGS });
  useEffect(() => { if (settings) form.reset(settings); }, [settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const currency = form.watch('currency');

  const save = useMutation({
    mutationFn: (v: RoiSettings) => api.put<RoiSettings>('/insights/roi', v),
    onSuccess: () => {
      toast.success(tn('roiSaved'));
      void qc.invalidateQueries({ queryKey: ['insights'] });
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  return (
    <Card className="p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg leading-tight">{tn('roiTitle')}</h2>
          <p className="mt-1 max-w-xl text-ui text-fg-muted">{tn('roiIntro')}</p>
        </div>
        <div className="text-right">
          <div className="text-3xl font-medium leading-none tracking-tight tabular-nums">{overview.roi.hoursSaved.toLocaleString(appLocale(), { maximumFractionDigits: 1 })} h</div>
          <div className="mt-1 text-xs text-fg-subtle">{tn('savedIn', { value: money(overview.roi.value, overview.roi.currency), days: overview.days })}</div>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
        <TableContainer className="self-start">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{tn('colAction')}</TableHead><TableHead numeric>{tn('colCount')}</TableHead><TableHead numeric>{tn('colHours')}</TableHead><TableHead numeric>{tn('colValue')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.roi.byFeature.map((f) => (
                <TableRow key={f.feature}>
                  <TableCell>{tn(`features.${f.feature}`)}</TableCell>
                  <TableCell numeric>{f.actions.toLocaleString(appLocale())}</TableCell>
                  <TableCell numeric className="text-fg-muted">{f.hours.toFixed(1)}</TableCell>
                  <TableCell numeric className="text-fg-muted">{money(f.value, overview.roi.currency)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>

        <Form form={form} onSubmit={(v) => save.mutate(v)} className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-3">
          <FormField form={form} name="hourlyRate" label={tn('hourlyRate', { currency: (currency || '').toUpperCase() })}>
            {(f) => <Input type="number" inputMode="decimal" min={0} step={1} {...f} />}
          </FormField>
          <FormField form={form} name="currency" label={tn('currency')}>
            {(f) => <Input maxLength={3} className="uppercase" autoCapitalize="characters" {...f} />}
          </FormField>
          <div className="grid grid-cols-2 gap-2">
            {FEATURE_KEYS.map((k) => (
              <FormField key={k} form={form} name={`minutesPerAction.${k}`} label={tn('minutesLabel', { feature: tn(`features.${k}`) })}>
                {(f) => <Input type="number" inputMode="numeric" min={0} max={600} step={1} {...f} />}
              </FormField>
            ))}
          </div>
          <FormRootError form={form} />
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-fg-subtle">{settings ? tn('savedForWorkspace') : tn('defaultsShown')}</span>
            <SubmitButton form={form} size="sm" loading={save.isPending}>{tc('save')}</SubmitButton>
          </div>
        </Form>
      </div>
    </Card>
  );
}

// ───────── Ask ─────────

const SAMPLE_QUESTIONS = [
  'How many feature actions per feature last 30 days?',
  'Which members were most active this week?',
  'What is our estimated AI cost by model tier over 90 days?',
  'How many people were active over the last year?',
];

export function AskPanel() {
  const tn = useTranslations('insights.panels');
  const [question, setQuestion] = useState('');
  const [result, setResult] = useState<InsightsAskDTO | null>(null);
  const ask = useMutation({
    mutationFn: (q: string) => api.post<InsightsAskDTO>('/insights/ask', { question: q }),
    onSuccess: (r) => setResult(r),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = (q: string) => {
    const t = q.trim();
    if (t.length < 3 || ask.isPending) return;
    setQuestion(t);
    ask.mutate(t);
  };
  const s = result?.chart.series;
  const isArea = result?.chart.kind === 'area';
  const data = s?.rows ?? [];
  const isCost = s?.spec.metric === 'estimated_cost';
  const fmt = (n: number) => (isCost ? `$${n.toLocaleString(appLocale(), { maximumFractionDigits: 2 })}` : compact.format(n));

  return (
    <Card className="p-5">
      <div className="mb-1 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-accent" aria-hidden />
        <h2 className="font-display text-lg leading-tight">{tn('askTitle')}</h2>
      </div>
      <p className="mb-3 text-xs text-fg-subtle">{tn('askIntro')}</p>
      <form method="post" className="flex gap-2" onSubmit={(e) => { e.preventDefault(); submit(question); }}>
        <Textarea
          aria-label={tn('questionAria')}
          rows={1}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(question); } }}
          placeholder={tn('askPlaceholder')}
          maxLength={500}
          className="min-h-9 resize-none"
        />
        <Button type="submit" loading={ask.isPending} disabled={question.trim().length < 3} aria-label={tn('ask')}>
          <Send className="h-4 w-4" />
        </Button>
      </form>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {SAMPLE_QUESTIONS.map((q) => (
          <button key={q} type="button" onClick={() => submit(q)} className="rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
            {q}
          </button>
        ))}
      </div>

      {ask.isPending && <Skeleton className="mt-4 h-40 w-full rounded-md" />}
      {result && s && !ask.isPending && (
        <div className="mt-4 flex flex-col gap-3">
          <p className="text-sm leading-relaxed">{result.answer}</p>
          <p className="text-2xs text-fg-subtle">
            {tn('report', { metric: s.metric.replace(/_/g, ' '), group: s.groupBy === 'none' ? tn('notAtAll') : s.groupBy, days: s.days })}
            {result.usedFallback && ` · ${tn('defaultView')}`}
          </p>
          <div className="h-56 w-full" role="img" aria-label={tn('answerChart')}>
            <LazySeriesChart kind={isArea ? 'area' : 'bar'} rows={data} series={s.series} fmt={fmt} allowDecimals={isCost} areaName={tn('all')} gradientId="askFill" />
          </div>
          {s.totals.length > 0 && (
            <ul className="flex flex-wrap gap-2 text-xs">
              {s.totals.map((t, i) => (
                <li key={t.key} className="flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1">
                  <span className="h-2 w-2 rounded-full" style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} aria-hidden />
                  <span>{t.label}</span>
                  <span className="tabular-nums text-fg-muted">{fmt(t.value)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {!result && !ask.isPending && (
        <p className="mt-4 text-xs text-fg-subtle">{tn('tryOne')}</p>
      )}
      {ask.isError && !ask.isPending && <EmptyState title={tn('askError')} description={tn('askErrorDescription')} />}
    </Card>
  );
}

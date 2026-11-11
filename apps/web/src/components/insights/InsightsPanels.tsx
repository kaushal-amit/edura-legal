'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Send, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_ROI_SETTINGS, type InsightFeature, type InsightsAskDTO, type InsightsGroupRowDTO, type InsightsOverviewDTO,
  type InsightsUserRowDTO, type RoiSettings,
} from '@edura/shared';
import { Badge, Button, Card, EmptyState, Field, Input, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { axisTick, compact, dayLabel, money, SERIES_COLORS, tooltipStyle } from './chart';

// ───────── KPI tiles ─────────

export function KpiTiles({ overview }: { overview: InsightsOverviewDTO }) {
  const k = overview.kpis;
  const tiles: { label: string; value: string; exact?: string; hint?: string }[] = [
    { label: 'Active today', value: compact.format(k.dau), exact: k.dau.toLocaleString(), hint: `${k.wau} in 7 days · ${k.mau} in 30 days` },
    { label: 'Active in period', value: compact.format(k.activeUsers), exact: k.activeUsers.toLocaleString(), hint: `${overview.days} day window` },
    { label: 'Feature actions', value: compact.format(k.featureActions), exact: k.featureActions.toLocaleString(), hint: 'Messages, runs, drafts, reviews' },
    { label: 'AI model calls', value: compact.format(k.llmCalls), exact: k.llmCalls.toLocaleString(), hint: `${compact.format(k.inputTokens + k.outputTokens)} tokens` },
    { label: 'Estimated AI cost', value: money(k.estimatedCost), hint: 'List-price estimate' },
    { label: 'Hours saved', value: overview.roi.configured ? `${overview.roi.hoursSaved.toLocaleString(undefined, { maximumFractionDigits: 1 })} h` : 'Not set', hint: overview.roi.configured ? `≈ ${money(overview.roi.value, overview.roi.currency)} at your rate` : 'Set the ROI assumptions below' },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-3 2xl:grid-cols-6">
      {tiles.map((t) => (
        <Card key={t.label} className="px-4 py-3.5">
          <div className="text-xs text-fg-muted">{t.label}</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight" title={t.exact}>{t.value}</div>
          {t.hint && <div className="mt-1 text-[11px] text-fg-subtle">{t.hint}</div>}
        </Card>
      ))}
    </div>
  );
}

// ───────── Tables ─────────

const th = 'px-4 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-fg-subtle';
const td = 'px-4 py-2 align-top text-[13px]';

export function UsersTable({ rows, loading }: { rows: InsightsUserRowDTO[] | undefined; loading: boolean }) {
  if (loading) return <Skeleton className="h-64 rounded-lg" />;
  if (!rows || rows.length === 0) return <Card><p className="py-10 text-center text-[13px] text-fg-subtle">No member activity in this period.</p></Card>;
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[560px]">
        <thead className="border-b border-border bg-surface-2/60">
          <tr><th className={th}>Member</th><th className={th}>Actions</th><th className={th}>AI calls</th><th className={th}>Tokens</th><th className={th}>Est. cost</th><th className={th}>Last active</th></tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.userId}>
              <td className={td}><div className="font-medium">{r.name}</div><div className="text-xs text-fg-subtle">{r.email}</div></td>
              <td className={cn(td, 'tabular-nums')}>{r.actions.toLocaleString()}</td>
              <td className={cn(td, 'tabular-nums')}>{r.llmCalls.toLocaleString()}</td>
              <td className={cn(td, 'tabular-nums text-fg-muted')}>{compact.format(r.tokens)}</td>
              <td className={cn(td, 'tabular-nums text-fg-muted')}>{money(r.estimatedCost)}</td>
              <td className={cn(td, 'whitespace-nowrap text-fg-muted')}>{r.lastActiveAt ? new Date(r.lastActiveAt).toLocaleDateString() : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export function GroupsTable({ rows, loading }: { rows: InsightsGroupRowDTO[] | undefined; loading: boolean }) {
  if (loading) return <Skeleton className="h-64 rounded-lg" />;
  if (!rows || rows.length === 0) {
    return (
      <Card>
        <EmptyState title="No groups yet" description="Groups are created in Settings → Groups and walls. Usage is then summarised per group here." />
      </Card>
    );
  }
  return (
    <Card className="overflow-x-auto">
      <table className="w-full min-w-[520px]">
        <thead className="border-b border-border bg-surface-2/60">
          <tr><th className={th}>Group</th><th className={th}>Members</th><th className={th}>Active</th><th className={th}>Actions</th><th className={th}>AI calls</th><th className={th}>Est. cost</th></tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.groupId}>
              <td className={cn(td, 'font-medium')}>{r.name}</td>
              <td className={cn(td, 'tabular-nums text-fg-muted')}>{r.members}</td>
              <td className={cn(td, 'tabular-nums')}>{r.activeMembers}</td>
              <td className={cn(td, 'tabular-nums')}>{r.actions.toLocaleString()}</td>
              <td className={cn(td, 'tabular-nums text-fg-muted')}>{r.llmCalls.toLocaleString()}</td>
              <td className={cn(td, 'tabular-nums text-fg-muted')}>{money(r.estimatedCost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export function ModelTable({ overview }: { overview: InsightsOverviewDTO }) {
  const rows = overview.byModel;
  return (
    <Card className="overflow-x-auto">
      <h2 className="px-4 pt-4 text-[13px] font-medium">Model and token usage</h2>
      {rows.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-fg-subtle">No model calls in this period.</p>
      ) : (
        <table className="mt-2 w-full min-w-[480px]">
          <thead className="border-b border-border bg-surface-2/60">
            <tr><th className={th}>Model</th><th className={th}>Tier</th><th className={th}>Calls</th><th className={th}>Input</th><th className={th}>Output</th><th className={th}>Est. cost</th></tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((r) => (
              <tr key={r.model}>
                <td className={cn(td, 'font-mono text-xs')}>{r.model}</td>
                <td className={td}><Badge>{r.tier}</Badge></td>
                <td className={cn(td, 'tabular-nums')}>{r.calls.toLocaleString()}</td>
                <td className={cn(td, 'tabular-nums text-fg-muted')}>{compact.format(r.inputTokens)}</td>
                <td className={cn(td, 'tabular-nums text-fg-muted')}>{compact.format(r.outputTokens)}</td>
                <td className={cn(td, 'tabular-nums text-fg-muted')}>{money(r.estimatedCost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

// ───────── ROI ─────────

const FEATURE_NAMES: Record<InsightFeature, string> = {
  assist: 'Assist answer', grid: 'Review-grid run', workflow: 'Workflow run', agent: 'Agent run',
  contract: 'Contract review', matter: 'Matter update', watch: 'Watch item action',
};

export function RoiCard({ settings, overview }: { settings: RoiSettings | undefined; overview: InsightsOverviewDTO }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<RoiSettings>(DEFAULT_ROI_SETTINGS);
  useEffect(() => { if (settings) setDraft(settings); }, [settings]);

  const save = useMutation({
    mutationFn: () => api.put<RoiSettings>('/insights/roi', draft),
    onSuccess: () => {
      toast.success('ROI assumptions saved');
      void qc.invalidateQueries({ queryKey: ['insights'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const setMinutes = (f: InsightFeature, v: number) => setDraft((d) => ({ ...d, minutesPerAction: { ...d.minutesPerAction, [f]: v } }));
  const valid = draft.hourlyRate >= 0 && Object.values(draft.minutesPerAction).every((n) => n >= 0 && n <= 600);

  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[13px] font-medium">Return on investment</h2>
          <p className="mt-0.5 text-xs text-fg-subtle">Minutes each action would have taken without the tool, multiplied by activity in this period.</p>
        </div>
        <div className="text-right">
          <div className="text-2xl font-semibold tabular-nums">{overview.roi.hoursSaved.toLocaleString(undefined, { maximumFractionDigits: 1 })} h</div>
          <div className="text-xs text-fg-muted">≈ {money(overview.roi.value, overview.roi.currency)} saved in {overview.days} days</div>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-fg-subtle">
                <th className="py-1.5 font-medium">Action</th><th className="py-1.5 text-right font-medium">Count</th><th className="py-1.5 text-right font-medium">Hours</th><th className="py-1.5 text-right font-medium">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {overview.roi.byFeature.map((f) => (
                <tr key={f.feature}>
                  <td className="py-1.5">{FEATURE_NAMES[f.feature]}</td>
                  <td className="py-1.5 text-right tabular-nums">{f.actions.toLocaleString()}</td>
                  <td className="py-1.5 text-right tabular-nums text-fg-muted">{f.hours.toFixed(1)}</td>
                  <td className="py-1.5 text-right tabular-nums text-fg-muted">{money(f.value, overview.roi.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <form className="flex flex-col gap-3 rounded-md border border-border p-3" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(); }}>
          <Field label={`Hourly rate (${draft.currency})`} htmlFor="roi-rate">
            <Input id="roi-rate" type="number" min={0} step={1} value={draft.hourlyRate} onChange={(e) => setDraft((d) => ({ ...d, hourlyRate: Number(e.target.value) }))} />
          </Field>
          <Field label="Currency" htmlFor="roi-currency">
            <Input id="roi-currency" value={draft.currency} maxLength={3} onChange={(e) => setDraft((d) => ({ ...d, currency: e.target.value.toUpperCase() }))} />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            {(Object.keys(FEATURE_NAMES) as InsightFeature[]).map((f) => (
              <Field key={f} label={`${FEATURE_NAMES[f]} (min)`} htmlFor={`roi-${f}`}>
                <Input id={`roi-${f}`} type="number" min={0} max={600} step={1} value={draft.minutesPerAction[f]} onChange={(e) => setMinutes(f, Number(e.target.value))} />
              </Field>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-fg-subtle">{settings ? 'Saved for this workspace.' : 'Defaults shown. Save to use them.'}</span>
            <Button type="submit" size="sm" disabled={!valid} loading={save.isPending}>Save</Button>
          </div>
        </form>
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
  const fmt = (n: number) => (isCost ? `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : compact.format(n));

  return (
    <Card className="p-4">
      <div className="mb-1 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-accent" />
        <h2 className="text-[13px] font-medium">Ask about usage</h2>
      </div>
      <p className="mb-3 text-xs text-fg-subtle">Plain questions become a fixed report over this workspace’s usage data. Nothing you type is run as a query.</p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); submit(question); }}>
        <Textarea
          aria-label="Question about usage"
          rows={1}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(question); } }}
          placeholder="e.g. Which features grew most in the last 90 days?"
          maxLength={500}
          className="min-h-9 resize-none"
        />
        <Button type="submit" loading={ask.isPending} disabled={question.trim().length < 3} aria-label="Ask">
          <Send className="h-4 w-4" />
        </Button>
      </form>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {SAMPLE_QUESTIONS.map((q) => (
          <button key={q} type="button" onClick={() => submit(q)} className="rounded-full border border-border px-2.5 py-1 text-[11.5px] text-fg-muted hover:bg-surface-2 hover:text-fg">
            {q}
          </button>
        ))}
      </div>

      {ask.isPending && <Skeleton className="mt-4 h-40 w-full rounded-md" />}
      {result && s && !ask.isPending && (
        <div className="mt-4 flex flex-col gap-3">
          <p className="text-[13.5px] leading-relaxed">{result.answer}</p>
          <p className="text-[11px] text-fg-subtle">
            Report: {s.metric.replace(/_/g, ' ')} · grouped {s.groupBy === 'none' ? 'not at all' : s.groupBy} · last {s.days} days
            {result.usedFallback && ' · default view'}
          </p>
          <div className="h-56 w-full" role="img" aria-label="Answer chart">
            <ResponsiveContainer width="100%" height="100%">
              {isArea ? (
                <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="askFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.28} />
                      <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="var(--border)" />
                  <XAxis dataKey="day" tickFormatter={dayLabel} tick={axisTick} tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis tick={axisTick} tickFormatter={fmt} tickLine={false} axisLine={false} width={48} />
                  <Tooltip contentStyle={tooltipStyle} labelFormatter={(d) => dayLabel(String(d))} formatter={(v) => fmt(Number(v))} />
                  <Area type="monotone" dataKey="all" stroke="var(--accent)" strokeWidth={2} fill="url(#askFill)" name="All" />
                </AreaChart>
              ) : (
                <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--border)" />
                  <XAxis dataKey="day" tickFormatter={dayLabel} tick={axisTick} tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis tick={axisTick} tickFormatter={fmt} tickLine={false} axisLine={false} width={48} />
                  <Tooltip contentStyle={tooltipStyle} labelFormatter={(d) => dayLabel(String(d))} formatter={(v) => fmt(Number(v))} cursor={{ fill: 'var(--surface-2)' }} />
                  {s.series.map((sr, i) => (
                    <Bar key={sr.key} dataKey={sr.key} name={sr.label} stackId="a" fill={SERIES_COLORS[i % SERIES_COLORS.length]} />
                  ))}
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
          {s.totals.length > 0 && (
            <ul className="flex flex-wrap gap-2 text-[12px]">
              {s.totals.map((t, i) => (
                <li key={t.key} className="flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1">
                  <span className="h-2 w-2 rounded-full" style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} />
                  <span>{t.label}</span>
                  <span className="tabular-nums text-fg-muted">{fmt(t.value)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {!result && !ask.isPending && (
        <p className="mt-4 text-[12px] text-fg-subtle">Try one of the questions above, or write your own.</p>
      )}
      {ask.isError && !ask.isPending && <EmptyState title="That question could not be answered" description="Try rephrasing it." />}
    </Card>
  );
}

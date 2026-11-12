'use client';
// Phase 11 — B3: Command Center extras on Insights — export the view as a Word report or a slide summary, saved
// analytics questions (re-run on demand, optional weekly email), and the releases panel (preview rollout).
import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileText, FlaskConical, Play, Plus, Presentation, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { z } from 'zod';
import {
  INSIGHT_FEATURES, INSIGHT_GROUP_BY, INSIGHT_METRICS, INSIGHT_PERIODS, SaveInsightQuestionSchema,
  type ReleaseFeatureDTO, type ReleasesDTO, type SavedInsightQuestionDTO, type SavedInsightRunDTO,
} from '@edura/shared';
import {
  Button, Card, Checkbox, Dialog, DialogContent, EmptyState, ErrorState, Input, Menu, MenuContent, MenuItem, MenuTrigger, Select, SkeletonRows,
  StatusDot, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow, Tooltip, buttonVariants, type Tone,
} from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { SectionTitle } from '@/components/insights/metrics';
import { useExportPolicy } from '@/components/p11/ExportPolicyCard';
import { PreviewBadge } from '@/components/p11/PreviewBadge';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';

const QKEY = ['insights', 'questions'] as const;

// ───────────────────────── report export ─────────────────────────

export function InsightsExportMenu({ days, questionId, size = 'md' }: { days: number; questionId?: string; size?: 'sm' | 'md' }) {
  const t = useTranslations('p11.insights.export');
  const policy = useExportPolicy();
  const allowed = policy.data?.canExport ?? false;
  const href = (format: 'docx' | 'pptx') => api.url(`/insights/report?format=${format}&days=${days}${questionId ? `&questionId=${questionId}` : ''}`);
  const button = (
    <Button variant="secondary" size={size === 'sm' ? 'sm' : undefined} disabled={!allowed} aria-label={t('button')}>
      <Download className="h-4 w-4" />{size === 'sm' ? null : t('button')}
    </Button>
  );
  if (!allowed) return <Tooltip content={policy.isLoading ? t('button') : t('notAllowed')}><span className="inline-flex">{button}</span></Tooltip>;
  return (
    <Menu>
      <MenuTrigger asChild>{button}</MenuTrigger>
      <MenuContent align="end">
        <MenuItem asChild><a href={href('docx')} download><FileText className="h-4 w-4" />{t('docx')}</a></MenuItem>
        <MenuItem asChild><a href={href('pptx')} download><Presentation className="h-4 w-4" />{t('pptx')}</a></MenuItem>
      </MenuContent>
    </Menu>
  );
}

// ───────────────────────── saved questions ─────────────────────────

const formSchema = SaveInsightQuestionSchema.extend({
  scheduleDay: z.coerce.number().int().min(0).max(6),
  featureFilter: z.string(),
}).omit({ spec: true }).extend({
  metric: z.enum(INSIGHT_METRICS), groupBy: z.enum(INSIGHT_GROUP_BY), period: z.enum(INSIGHT_PERIODS),
});

function NewQuestionDialog({ onDone }: { onDone: () => void }) {
  const t = useTranslations('p11.insights.saved');
  const ti = useTranslations('insights');
  const qc = useQueryClient();
  const form = useZodForm(formSchema, {
    defaultValues: { name: '', question: '', metric: 'feature_actions', groupBy: 'feature', period: '30d', featureFilter: '', scheduleWeekly: false, scheduleDay: 1 },
  });
  const save = useMutation({
    mutationFn: (v: z.output<typeof formSchema>) => api.post<SavedInsightQuestionDTO>('/insights/questions', {
      name: v.name, question: v.question, scheduleWeekly: v.scheduleWeekly, scheduleDay: v.scheduleDay,
      spec: { metric: v.metric, groupBy: v.groupBy, period: v.period, filters: { feature: v.featureFilter || null } },
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: QKEY }); toast.success(t('saved')); onDone(); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const weekly = form.watch('scheduleWeekly');
  return (
    <DialogContent title={t('newTitle')} description={t('newDescription')} className="w-[min(600px,calc(100vw-32px))]">
      <Form form={form} onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)} className="flex flex-col gap-4">
        <FormField form={form} name="name" label={t('name')} required>{(f) => <Input maxLength={120} className="text-base sm:text-ui" {...f} />}</FormField>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField form={form} name="metric" label={t('metric')}>
            {(f) => <Select {...f}>{INSIGHT_METRICS.map((m) => <option key={m} value={m}>{ti(`charts.metrics.${m}`)}</option>)}</Select>}
          </FormField>
          <FormField form={form} name="groupBy" label={t('groupBy')}>
            {(f) => <Select {...f}>{INSIGHT_GROUP_BY.map((g) => <option key={g} value={g}>{ti(`charts.groups.${g}`)}</option>)}</Select>}
          </FormField>
          <FormField form={form} name="period" label={t('period')}>
            {(f) => <Select {...f}>{INSIGHT_PERIODS.map((p) => <option key={p} value={p}>{t(`periods.${p}`)}</option>)}</Select>}
          </FormField>
          <FormField form={form} name="featureFilter" label={t('feature')}>
            {(f) => <Select {...f}><option value="">{t('allFeatures')}</option>{INSIGHT_FEATURES.map((x) => <option key={x} value={x}>{ti(`panels.features.${x}`)}</option>)}</Select>}
          </FormField>
        </div>
        <FormField form={form} name="scheduleWeekly" label={t('weekly')} hint={t('weeklyHint')}
          render={({ value, setValue, id }) => (
            <label htmlFor={id} className="flex cursor-pointer items-center gap-2 text-ui">
              <Checkbox id={id} checked={value === true} onCheckedChange={(v) => setValue(v === true)} />{t('weeklyLabel')}
            </label>
          )} />
        {weekly && (
          <FormField form={form} name="scheduleDay" label={t('day')}>
            {(f) => <Select {...f} className="w-48">{[1, 2, 3, 4, 5, 6, 0].map((d) => <option key={d} value={d}>{t(`days.${d}`)}</option>)}</Select>}
          </FormField>
        )}
        <FormRootError form={form} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onDone}>{t('cancel')}</Button>
          <SubmitButton form={form} loading={save.isPending}>{t('save')}</SubmitButton>
        </div>
      </Form>
    </DialogContent>
  );
}

function RunResult({ run }: { run: SavedInsightRunDTO }) {
  const t = useTranslations('p11.insights.saved');
  const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-raised p-3">
      <p className="text-ui leading-relaxed text-fg">{run.answer}</p>
      {run.series.totals.length > 1 && (
        <ul className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
          {run.series.totals.slice(0, 10).map((x) => (
            <li key={x.key} className="flex justify-between gap-3"><span className="truncate text-fg-muted">{x.label}</span><span className="tabular-nums text-fg">{fmt(x.value)}</span></li>
          ))}
        </ul>
      )}
      <p className="text-2xs text-fg-subtle">{t('ranNow')}</p>
    </div>
  );
}

function QuestionRow({ q, days }: { q: SavedInsightQuestionDTO; days: number }) {
  const t = useTranslations('p11.insights.saved');
  const ti = useTranslations('insights');
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const qc = useQueryClient();
  const [result, setResult] = React.useState<SavedInsightRunDTO | null>(null);
  const run = useMutation({
    mutationFn: () => api.post<SavedInsightRunDTO>(`/insights/questions/${q.id}/run`),
    onSuccess: (r) => { setResult(r); qc.setQueryData<SavedInsightQuestionDTO[]>(QKEY, (l) => l?.map((x) => (x.id === q.id ? r.question : x))); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const weekly = useMutation({
    mutationFn: (on: boolean) => api.patch<SavedInsightQuestionDTO>(`/insights/questions/${q.id}`, { scheduleWeekly: on }),
    onMutate: async (on) => {
      await qc.cancelQueries({ queryKey: QKEY });
      const prev = qc.getQueryData<SavedInsightQuestionDTO[]>(QKEY);
      qc.setQueryData<SavedInsightQuestionDTO[]>(QKEY, (l) => l?.map((x) => (x.id === q.id ? { ...x, scheduleWeekly: on } : x)));
      return { prev };
    },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(QKEY, ctx.prev); toast.error(errorMessage(e)); },
    onSettled: () => qc.invalidateQueries({ queryKey: QKEY }),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/insights/questions/${q.id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: QKEY }); toast.success(t('deleted')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-medium text-fg">{q.name}</div>
          <div className="mt-0.5 text-xs text-fg-subtle">
            {ti(`charts.metrics.${q.spec.metric}`)} · {ti(`charts.groups.${q.spec.groupBy}`)} · {t(`periods.${q.spec.period}`)}
            {q.spec.filters.feature ? ` · ${ti(`panels.features.${q.spec.filters.feature}`)}` : ''}
            {' · '}{q.lastRunAt ? t('lastRun', { date: format.relativeTime(new Date(q.lastRunAt), now) }) : t('never')}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <label className="mr-1 inline-flex items-center gap-1.5 text-xs text-fg-muted">
            <Checkbox checked={q.scheduleWeekly} onCheckedChange={(v) => weekly.mutate(v === true)} aria-label={t('weeklyToggle', { name: q.name })} />
            {q.scheduleWeekly ? t('weeklyOn', { day: t(`days.${q.scheduleDay}`) }) : t('weeklyShort')}
          </label>
          <Button size="sm" variant="secondary" loading={run.isPending} onClick={() => run.mutate()}><Play className="h-3.5 w-3.5" />{t('run')}</Button>
          <InsightsExportMenu days={days} questionId={q.id} size="sm" />
          <Button size="icon-sm" variant="ghost" aria-label={t('delete', { name: q.name })} loading={remove.isPending} onClick={() => remove.mutate()}><Trash2 className="h-3.5 w-3.5" /></Button>
        </div>
      </div>
      {result && <RunResult run={result} />}
    </li>
  );
}

export function SavedQuestionsPanel({ days }: { days: number }) {
  const t = useTranslations('p11.insights.saved');
  const q = useQuery({ queryKey: QKEY, queryFn: () => api.get<SavedInsightQuestionDTO[]>('/insights/questions') });
  const [open, setOpen] = React.useState(false);
  return (
    <section aria-labelledby="saved-questions">
      <SectionTitle id="saved-questions" actions={<Button size="sm" variant="secondary" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" />{t('new')}</Button>}>{t('title')}</SectionTitle>
      <p className="-mt-1 mb-3 text-ui text-fg-muted">{t('description')}</p>
      {q.isLoading ? <SkeletonRows rows={3} /> : q.isError ? (
        <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <Card><EmptyState compact title={t('empty')} description={t('emptyDescription')} /></Card>
      ) : (
        <Card><ul className="divide-y divide-border">{q.data.map((x) => <QuestionRow key={x.id} q={x} days={days} />)}</ul></Card>
      )}
      <Dialog open={open} onOpenChange={setOpen}>{open && <NewQuestionDialog onDone={() => setOpen(false)} />}</Dialog>
    </section>
  );
}

// ───────────────────────── releases ─────────────────────────

const STATE_TONE: Record<ReleaseFeatureDTO['state'], Tone> = { terms_required: 'caution', off: 'neutral', groups: 'info', workspace: 'positive' };

export function ReleasesPanel() {
  const t = useTranslations('p11.insights.releases');
  const q = useQuery({ queryKey: ['admin-releases'], queryFn: () => api.get<ReleasesDTO>('/admin/releases') });
  return (
    <section aria-labelledby="releases-heading">
      <SectionTitle id="releases-heading" actions={<Link href="/settings?tab=features" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>{t('manage')}</Link>}>{t('title')}</SectionTitle>
      <p className="-mt-1 mb-3 text-ui text-fg-muted">{t('description')}</p>
      {q.isLoading ? <SkeletonRows rows={3} /> : q.isError ? (
        <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : !q.data?.features.length ? (
        <Card><EmptyState compact icon={<FlaskConical />} title={t('empty')} /></Card>
      ) : (
        <>
          {!q.data.termsAccepted && <p className="mb-3 text-xs text-caution">{t('termsRequired')}</p>}
          <TableContainer>
            <Table className="min-w-[620px]">
              <TableHeader><TableRow>
                <TableHead>{t('colFeature')}</TableHead><TableHead>{t('colRollout')}</TableHead><TableHead numeric>{t('colUses')}</TableHead><TableHead numeric>{t('colPeople')}</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {q.data.features.map((f) => (
                  <TableRow key={f.key}>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2 font-medium">{t(`features.${f.key}.label`)}<PreviewBadge compact /></div>
                      <div className="text-2xs text-fg-subtle">{t(`features.${f.key}.description`)}</div>
                    </TableCell>
                    <TableCell><StatusDot tone={STATE_TONE[f.state]} label={f.state === 'groups' ? t('state.groups', { count: f.groupCount }) : t(`state.${f.state}`)} /></TableCell>
                    <TableCell numeric>{f.usage30d.actions}</TableCell>
                    <TableCell numeric>{f.usage30d.users}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          <p className="mt-2 text-xs text-fg-subtle">{t('metered')}</p>
        </>
      )}
    </section>
  );
}

export function InsightsExtras({ days }: { days: number }) {
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <SavedQuestionsPanel days={days} />
      <ReleasesPanel />
    </div>
  );
}


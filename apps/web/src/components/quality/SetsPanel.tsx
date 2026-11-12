'use client';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { EvalEstimateDTO, EvalRunDetailDTO, EvalSetDTO } from '@edura/shared';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Skeleton, StatusDot } from '@/components/ui';
import { Form, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { ApiError, api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { usd, useEvalLabels } from './LineChart';

const STATUS_TONE: Record<string, 'neutral' | 'accent' | 'positive' | 'caution' | 'negative'> = {
  queued: 'neutral', running: 'accent', batch_pending: 'accent', done: 'positive', failed: 'negative', cancelled: 'neutral',
};

/** Built-in golden sets, each with a Run button that opens the estimate and the confirmation. */
export function SetsPanel({ onStarted }: { onStarted: (runId: string) => void }) {
  const t = useTranslations('quality.sets');
  const labels = useEvalLabels();
  const [active, setActive] = useState<EvalSetDTO | null>(null);
  const sets = useQuery({ queryKey: ['evals', 'sets'], queryFn: () => api.get<EvalSetDTO[]>('/evals/sets') });

  if (sets.isLoading) return <div className="grid gap-3 md:grid-cols-2"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;
  if (sets.isError) return <ErrorState title={t('loadError')} description={errorMessage(sets.error)} onRetry={() => sets.refetch()} />;
  if (!sets.data?.length) return <EmptyState title={t('noSets')} description={t('noSetsDescription')} />;

  return (
    <div className="space-y-6">
      <p className="max-w-2xl text-ui text-fg-muted">
        {t('intro')}
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {sets.data.map((s) => (
          <Card key={s.id} className="flex flex-col gap-3 p-5 transition-shadow hover:shadow-raised">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-display text-lg leading-tight">{s.name}</div>
                <div className="mt-1 text-xs text-fg-subtle">{labels.feature(s.feature)} · {t('casesCount', { count: s.caseCount })} · v{s.version}</div>
              </div>
              {s.builtIn && <Badge variant="outline">{t('builtIn')}</Badge>}
            </div>
            <p className="text-ui leading-relaxed text-fg-muted">{s.description}</p>
            <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-subtle">
                {s.lastRun
                  ? <>{t('lastRun')} <StatusDot tone={STATUS_TONE[s.lastRun.status] ?? 'neutral'} label={labels.status(s.lastRun.status)} className="text-xs capitalize" /> <span>{new Date(s.lastRun.createdAt).toLocaleDateString()}</span></>
                  : t('neverRun')}
              </div>
              <Button size="sm" variant="secondary" onClick={() => setActive(s)}>{t('runSet')}</Button>
            </div>
          </Card>
        ))}
      </div>
      {active && <StartRunDialog set={active} onOpenChange={(o) => { if (!o) setActive(null); }} onStarted={(id) => { setActive(null); onStarted(id); }} />}
    </div>
  );
}

const startSchema = z.object({
  mode: z.enum(['live', 'batch']),
  confirmed: z.boolean().refine((v) => v, { message: 'validation.confirmRequired' }),
});

/** Estimate, mode and explicit confirmation. The server re-checks the confirmed figure before it starts. */
export function StartRunDialog({ set, onOpenChange, onStarted }: {
  set: EvalSetDTO | null; onOpenChange: (open: boolean) => void; onStarted: (runId: string) => void;
}) {
  const t = useTranslations('quality.sets');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(startSchema, { defaultValues: { mode: 'live', confirmed: false } });
  useEffect(() => { if (set) form.reset({ mode: 'live', confirmed: false }); }, [set?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const mode = form.watch('mode');
  const estimate = useQuery({
    queryKey: ['evals', 'estimate', set?.id, mode],
    queryFn: () => api.get<EvalEstimateDTO>(`/evals/sets/${set!.id}/estimate?mode=${mode}`),
    enabled: !!set,
  });

  async function start(v: z.output<typeof startSchema>) {
    if (!set || !estimate.data) return;
    try {
      const run = await api.post<EvalRunDetailDTO>('/evals/runs', {
        setId: set.id, mode: v.mode, confirmEstimateUsd: estimate.data.estimateUsd, confirm: true,
      });
      toast.success(t('queued'));
      qc.invalidateQueries({ queryKey: ['evals'] });
      onStarted(run.id);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const details = err.details as { details?: { estimateUsd?: number } } | undefined;
        form.setValue('confirmed', false);
        form.setError('root', { message: err.message });
        if (details?.details?.estimateUsd !== undefined) void estimate.refetch();
      } else {
        form.setError('root', { message: errorMessage(err) });
      }
    }
  }

  const e = estimate.data;
  const confirmed = form.watch('confirmed');
  return (
    <Dialog open={!!set} onOpenChange={onOpenChange}>
      <DialogContent title={set ? t('runNamed', { name: set.name }) : t('run')} description={t('startDescription')}>
        <Form form={form} onSubmit={start} className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-ui font-medium">{t('mode')}</legend>
            <label className="flex items-start gap-2 text-ui">
              <input type="radio" value="live" {...form.register('mode', { onChange: () => form.setValue('confirmed', false) })} className="mt-1" />
              <span><span className="font-medium">{t('live')}</span> <span className="text-fg-muted">{t('liveDescription')}</span></span>
            </label>
            <label className="flex items-start gap-2 text-ui">
              <input type="radio" value="batch" {...form.register('mode', { onChange: () => form.setValue('confirmed', false) })} className="mt-1" />
              <span><span className="font-medium">{t('batch')}</span> <span className="text-fg-muted">{t('batchDescription')}</span></span>
            </label>
          </fieldset>

          {estimate.isLoading && <Skeleton className="h-24" />}
          {estimate.isError && <p className="text-ui text-negative">{errorMessage(estimate.error)}</p>}
          {e && (
            <div className="space-y-3 rounded-lg border border-border bg-surface-sunken p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <div className="eyebrow">{t('estimatedCost')}</div>
                  <div className="mt-1 text-3xl font-medium leading-none tracking-tight tabular-nums" data-testid="eval-estimate">{usd(e.estimateUsd)}</div>
                </div>
                <div className="text-right text-xs text-fg-muted">{t('casesAbout', { cases: e.cases, value: usd(e.perCaseUsd) })}</div>
              </div>
              {e.mockMode && <p className="text-xs text-caution">{t('mockMode')}</p>}
              <ul className="list-disc space-y-1 pl-5 text-xs text-fg-muted">
                {e.assumptions.map((a) => <li key={a}>{a}</li>)}
              </ul>
              <div className="text-xs text-fg-subtle">
                {t('models')} {Object.entries(e.models).map(([k, v]) => `${k} ${v}`).join(' · ')}
              </div>
              <label className="flex items-start gap-2 text-ui">
                <Checkbox
                  checked={confirmed} onCheckedChange={(v) => form.setValue('confirmed', v === true, { shouldValidate: form.formState.isSubmitted })}
                  aria-label={t('confirmAria')} aria-invalid={!!form.formState.errors.confirmed || undefined}
                />
                <span>{t('confirmText', { value: usd(e.estimateUsd) })}</span>
              </label>
              {form.formState.errors.confirmed?.message && <p role="alert" className="text-xs text-negative">{form.formState.errors.confirmed.message}</p>}
            </div>
          )}

          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} disabled={!e}>{t('startRun')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

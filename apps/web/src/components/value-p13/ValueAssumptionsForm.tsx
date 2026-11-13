'use client';
// Phase 13 — V: per-workspace value assumptions (minutes per activity, the basis of each figure, rates). Admin only.
import { useEffect } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  DEFAULT_VALUE_ASSUMPTIONS, VALUE_ACTIVITIES, VALUE_BASES, VALUE_RATE_BASES, type ValueAssumptions, type ValueAssumptionsDTO,
} from '@edura/shared';
import { Button, Card, Checkbox, Input, Select, Skeleton } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { SectionTitle } from '@/components/insights/metrics';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';

// Mirrors ValueAssumptionsSchema; numbers come from text inputs, so they are coerced.
const activity = z.object({
  minutes: z.coerce.number().min(0).max(2400),
  enabled: z.boolean(),
  basis: z.enum(VALUE_BASES),
  sampleSize: z.union([z.literal(''), z.null(), z.coerce.number().int().min(0).max(100_000)]).transform((v) => (v === '' ? null : v)),
});
const schema = z.object({
  currency: z.string().trim().toUpperCase().length(3),
  rateBasis: z.enum(VALUE_RATE_BASES),
  blendedHourlyRate: z.coerce.number().min(0).max(100_000),
  outsideCounselHourlyRate: z.coerce.number().min(0).max(100_000),
  activities: z.object(Object.fromEntries(VALUE_ACTIVITIES.map((a) => [a, activity])) as Record<(typeof VALUE_ACTIVITIES)[number], typeof activity>),
});

export const VALUE_ASSUMPTIONS_KEY = ['insights', 'value', 'assumptions'] as const;

export function ValueAssumptionsForm() {
  const t = useTranslations('valueP13.assumptions');
  const ta = useTranslations('valueP13.activities');
  const ts = useTranslations('valueP13.activitySources');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: VALUE_ASSUMPTIONS_KEY, queryFn: () => api.get<ValueAssumptionsDTO>('/insights/value/assumptions') });
  const form = useZodForm(schema, { defaultValues: DEFAULT_VALUE_ASSUMPTIONS });
  useEffect(() => { if (q.data) form.reset(q.data.settings); }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: (v: ValueAssumptions) => api.put<ValueAssumptionsDTO>('/insights/value/assumptions', v),
    onSuccess: (d) => {
      qc.setQueryData(VALUE_ASSUMPTIONS_KEY, d);
      toast.success(t('saved'));
      void qc.invalidateQueries({ queryKey: ['insights', 'value'] });
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  if (!q.data) return <Skeleton className="h-[520px] rounded-lg" />;
  const currency = (form.watch('currency') || 'USD').toUpperCase();
  const rateBasis = form.watch('rateBasis');

  return (
    <section aria-labelledby="value-assumptions-heading">
      <SectionTitle id="value-assumptions-heading">{t('title')}</SectionTitle>
      <Card className="p-5">
        <p className="mb-4 max-w-3xl text-ui text-fg-muted">{t('intro')}</p>
        <Form form={form} onSubmit={(v) => save.mutate(v as ValueAssumptions)} className="flex flex-col gap-5">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <FormField form={form} name="rateBasis" label={t('rateBasis')}>
              {(f) => (
                <Select {...f}>
                  {VALUE_RATE_BASES.map((b) => <option key={b} value={b}>{t(`rateBases.${b}`)}</option>)}
                </Select>
              )}
            </FormField>
            <FormField form={form} name="blendedHourlyRate" label={t('blendedRate', { currency })} hint={rateBasis === 'blended' ? t('inUse') : undefined}>
              {(f) => <Input type="number" inputMode="decimal" min={0} step={1} {...f} />}
            </FormField>
            <FormField form={form} name="outsideCounselHourlyRate" label={t('outsideRate', { currency })} hint={rateBasis === 'outside_counsel' ? t('inUse') : undefined}>
              {(f) => <Input type="number" inputMode="decimal" min={0} step={1} {...f} />}
            </FormField>
            <FormField form={form} name="currency" label={t('currency')}>
              {(f) => <Input maxLength={3} className="uppercase" autoCapitalize="characters" {...f} />}
            </FormField>
          </div>

          <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {VALUE_ACTIVITIES.map((a) => {
              const enabled = form.watch(`activities.${a}.enabled`);
              const basis = form.watch(`activities.${a}.basis`);
              return (
                <div key={a} className="grid gap-3 p-3 md:grid-cols-[minmax(0,1.6fr)_7rem_10rem_7rem] md:items-start">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <Checkbox
                      className="mt-0.5" checked={enabled} aria-label={t('include', { activity: ta(a) })}
                      onCheckedChange={(c) => form.setValue(`activities.${a}.enabled`, c === true, { shouldDirty: true })}
                    />
                    <div className="min-w-0">
                      <div className="text-ui font-medium">{ta(a)}</div>
                      <div className="text-xs text-fg-subtle">{ts(a)} · {t('defaultMinutes', { minutes: q.data.defaults.activities[a].minutes })}</div>
                    </div>
                  </div>
                  <FormField form={form} name={`activities.${a}.minutes`} label={t('minutes')}>
                    {(f) => <Input type="number" inputMode="numeric" min={0} max={2400} step={1} disabled={!enabled} {...f} />}
                  </FormField>
                  <FormField form={form} name={`activities.${a}.basis`} label={t('basis')}>
                    {(f) => <Select disabled={!enabled} {...f}>{VALUE_BASES.map((b) => <option key={b} value={b}>{t(`bases.${b}`)}</option>)}</Select>}
                  </FormField>
                  <FormField form={form} name={`activities.${a}.sampleSize`} label={t('sampleSize')}>
                    {(f) => <Input type="number" inputMode="numeric" min={0} step={1} disabled={!enabled || basis !== 'timed_sample'} {...f} />}
                  </FormField>
                </div>
              );
            })}
          </div>

          <FormRootError form={form} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-fg-subtle">
              {q.data.configured
                ? t('savedBy', { name: q.data.updatedBy?.name ?? '—', date: q.data.updatedAt ? new Date(q.data.updatedAt).toLocaleDateString() : '—' })
                : t('defaultsShown')}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => form.reset(q.data.defaults)}><RotateCcw className="h-4 w-4" />{t('resetDefaults')}</Button>
              <SubmitButton form={form} size="sm" loading={save.isPending}>{t('save')}</SubmitButton>
            </div>
          </div>
        </Form>
      </Card>
    </section>
  );
}

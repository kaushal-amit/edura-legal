'use client';
// Phase 11 — B1: change plan, seats or billing interval, with a live proration preview and the downgrade pre-check.
import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { z } from 'zod';
import { OVERAGE_POLICIES, type ChangePreviewDTO, type PlanDTO, type SubscriptionDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { BILLING_ROOT, date, money, num } from '@/lib/billing';
import { FEATURES_QUERY_KEY } from '@/lib/features';
import { Button, Checkbox, Dialog, DialogContent, Input, Notice, SegmentedControl, Select, Skeleton } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';

const schema = z.object({
  planId: z.string().min(1),
  interval: z.enum(['month', 'year']),
  seatsFull: z.coerce.number().int().min(1).max(100_000),
  seatsViewer: z.coerce.number().int().min(0).max(100_000),
  overagePolicy: z.enum(OVERAGE_POLICIES),
  confirm: z.boolean(),
});
type Values = z.output<typeof schema>;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

export default function ChangePlanDialog({ open, onOpenChange, plans, subscription, initialPlanId, initialSeatsFull }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  plans: PlanDTO[];
  subscription: SubscriptionDTO;
  initialPlanId?: string;
  initialSeatsFull?: number;
}) {
  const t = useTranslations('billingP11');
  const locale = useLocale();
  const qc = useQueryClient();
  const selectable = plans.filter((p) => p.public && !p.trial && !p.contactSales);
  const startPlan = initialPlanId && selectable.some((p) => p.id === initialPlanId) ? initialPlanId
    : selectable.some((p) => p.id === subscription.planId) ? subscription.planId : selectable[0]?.id ?? '';
  const form = useZodForm(schema, {
    defaultValues: {
      planId: startPlan, interval: subscription.interval, seatsFull: initialSeatsFull ?? Math.max(1, subscription.seatsFull ?? 1),
      seatsViewer: subscription.seatsViewer ?? 0, overagePolicy: subscription.overagePolicy, confirm: false,
    },
  });
  const watched = form.watch();
  const req = useDebounced({
    planId: watched.planId, interval: watched.interval, seatsFull: Number(watched.seatsFull) || 1, seatsViewer: Number(watched.seatsViewer) || 0,
  }, 300);
  const valid = req.seatsFull >= 1 && req.seatsViewer >= 0 && !!req.planId;
  const preview = useQuery<ChangePreviewDTO, ApiError>({
    queryKey: ['billing', 'preview', req],
    queryFn: () => api.post<ChangePreviewDTO>('/billing/subscription/preview', req),
    enabled: open && valid,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const plan = plans.find((p) => p.id === watched.planId);
  const p = preview.data;

  const save = useMutation({
    mutationFn: (v: Values) => api.put<{ preview: ChangePreviewDTO }>('/billing/subscription', v),
    onSuccess: (r) => {
      toast.success(r.preview.effective === 'now' ? t('change.doneNow') : t('change.doneLater', { date: date(r.preview.effectiveAt, locale) }));
      void qc.invalidateQueries({ queryKey: BILLING_ROOT });
      void qc.invalidateQueries({ queryKey: FEATURES_QUERY_KEY });
      onOpenChange(false);
    },
    onError: (err) => form.setError('root', { message: errorMessage(err) }),
  });

  const submit = (v: Values) => {
    if (p?.problems.length && !v.confirm) {
      form.setError('confirm', { message: 'validation.confirmRequired' });
      return;
    }
    save.mutate(v);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('change.title')} description={t('change.description')} className="w-[min(640px,calc(100vw-32px))]">
        <Form form={form} onSubmit={submit} className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField form={form} name="planId" label={t('change.plan')} required>
              {(f) => (
                <Select {...f} className="text-base sm:text-ui">
                  {selectable.map((pl) => <option key={pl.id} value={pl.id}>{pl.name}</option>)}
                </Select>
              )}
            </FormField>
            <FormField form={form} name="interval" label={t('change.interval')} render={({ value, setValue }) => (
              <SegmentedControl
                value={value} onValueChange={(v) => setValue(v as Values['interval'])} aria-label={t('change.interval')}
                options={[{ value: 'month', label: t('interval.month') }, { value: 'year', label: t('interval.year') }]}
              />
            )} />
            <FormField form={form} name="seatsFull" label={t('change.seatsFull')} required
              hint={plan?.entitlements.limits.seats_full != null ? t('change.upTo', { n: num(plan.entitlements.limits.seats_full, locale) }) : undefined}>
              {(f) => <Input type="number" inputMode="numeric" min={1} className="text-base sm:text-ui" {...f} />}
            </FormField>
            <FormField form={form} name="seatsViewer" label={t('change.seatsViewer')}
              hint={plan ? t('change.viewerPrice', { price: money(plan.pricing.viewerSeatMonthCents, plan.pricing.currency, locale) }) : undefined}>
              {(f) => <Input type="number" inputMode="numeric" min={0} className="text-base sm:text-ui" {...f} />}
            </FormField>
            <FormField form={form} name="overagePolicy" label={t('overage.label')} className="sm:col-span-2" hint={t(`overage.${watched.overagePolicy}Hint`)}>
              {(f) => (
                <Select {...f} className="text-base sm:text-ui">
                  {OVERAGE_POLICIES.map((o) => <option key={o} value={o}>{t(`overage.${o}`)}</option>)}
                </Select>
              )}
            </FormField>
          </div>

          <div className="rounded-lg border border-border bg-surface-raised p-4" aria-live="polite">
            <p className="eyebrow mb-2">{t('change.preview')}</p>
            {preview.isLoading && <div className="space-y-2"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /></div>}
            {preview.isError && <p className="text-ui text-negative">{errorMessage(preview.error)}</p>}
            {p && !preview.isError && (
              <div className={preview.isFetching ? 'opacity-70 transition-opacity' : undefined}>
                <p className="text-ui text-fg">
                  {p.effective === 'now' ? t('change.effectiveNow') : t('change.effectiveLater', { date: date(p.effectiveAt, locale) })}
                </p>
                {p.lines.length > 0 && (
                  <ul className="mt-2 space-y-1 text-ui text-fg-muted">
                    {p.lines.map((l, i) => (
                      <li key={i} className="flex justify-between gap-4"><span className="min-w-0">{l.description}</span><span className="shrink-0 tabular-nums">{money(l.amountCents, p.currency, locale)}</span></li>
                    ))}
                  </ul>
                )}
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-ui">
                  <dt className="text-fg-muted">{t('change.dueNow')}</dt><dd className="text-right font-medium tabular-nums">{money(p.dueNowCents, p.currency, locale)}</dd>
                  <dt className="text-fg-muted">{t(`change.recurring.${watched.interval}`)}</dt><dd className="text-right tabular-nums">{money(p.nextRecurringCents, p.currency, locale)}</dd>
                  {p.creditsDelta > 0 && (<><dt className="text-fg-muted">{t('change.creditsAdded')}</dt><dd className="text-right tabular-nums">+{num(p.creditsDelta, locale)}</dd></>)}
                </dl>
              </div>
            )}
          </div>

          {p && p.problems.length > 0 && (
            <Notice tone="warning" title={t('change.problemsTitle')}>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {p.problems.map((pr, i) => (
                  <li key={i}>{pr.code === 'capability_in_use'
                    ? t('change.problemCapability', { capability: t(`capabilities.${pr.key as 'api_access'}`) })
                    : t('change.problemLimit', { limit: t(`limits.${pr.code as 'projects'}`), used: num(pr.used, locale, 2), max: num(pr.max ?? 0, locale) })}</li>
                ))}
              </ul>
              <FormField form={form} name="confirm" label={t('change.confirmLabel')} className="mt-3" render={({ value, setValue, id }) => (
                <label htmlFor={id} className="flex items-center gap-2 text-ui text-fg">
                  <Checkbox id={id} checked={!!value} onCheckedChange={(c) => setValue(c === true)} />
                  {t('change.confirm')}
                </label>
              )} />
            </Notice>
          )}

          <FormRootError form={form} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{p?.effective === 'period_end' ? t('change.schedule') : t('change.submit')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

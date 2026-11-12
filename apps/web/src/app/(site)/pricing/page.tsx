'use client';
// Phase 11 — B1: public pricing page (signed-out OK): the plans catalogue from GET /api/billing/plans.
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { BillingInterval, PlanDTO } from '@edura/shared';
import { errorMessage } from '@/lib/hooks';
import { usePlanCatalogue } from '@/lib/billing';
import { ErrorState, SegmentedControl, Skeleton, buttonVariants } from '@/components/ui';
import { PlanCompare } from '@/components/billing/PlanCompare';

export default function PricingPage() {
  const t = useTranslations('billingP11');
  const plans = usePlanCatalogue();
  const [interval, setInterval] = useState<BillingInterval>('month');
  const action = (p: PlanDTO) => p.contactSales
    ? <a href="mailto:sales@edura.example?subject=Enterprise%20plan" className={buttonVariants({ variant: 'secondary', className: 'w-full' })}>{t('compare.contact')}</a>
    : <Link href="/signup" className={buttonVariants({ variant: p.trial ? 'primary' : 'secondary', className: 'w-full' })}>{p.trial ? t('pricing.startTrial') : t('pricing.getStarted')}</Link>;
  return (
    <div className="space-y-8">
      <div className="mx-auto max-w-2xl text-center">
        <h1 className="font-display text-3xl sm:text-4xl">{t('pricing.title')}</h1>
        <p className="mt-3 text-sm leading-relaxed text-fg-muted">{t('pricing.subtitle')}</p>
        <div className="mt-6 flex justify-center">
          <SegmentedControl value={interval} onValueChange={(v) => setInterval(v as BillingInterval)} aria-label={t('change.interval')}
            options={[{ value: 'month', label: t('interval.month') }, { value: 'year', label: t('interval.yearSave') }]} />
        </div>
      </div>
      {plans.isLoading && (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true">
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[300px] rounded-lg" />)}
        </div>
      )}
      {plans.isError && <ErrorState description={errorMessage(plans.error)} onRetry={() => plans.refetch()} />}
      {plans.data && <PlanCompare plans={plans.data.plans} interval={interval} action={action} />}
      <div className="mx-auto grid max-w-4xl gap-6 text-ui leading-relaxed text-fg-muted sm:grid-cols-3">
        <div><h2 className="mb-1 font-medium text-fg">{t('pricing.creditsTitle')}</h2><p>{t('pricing.creditsBody')}</p></div>
        <div><h2 className="mb-1 font-medium text-fg">{t('pricing.seatsTitle')}</h2><p>{t('pricing.seatsBody')}</p></div>
        <div><h2 className="mb-1 font-medium text-fg">{t('pricing.invoiceTitle')}</h2><p>{t('pricing.invoiceBody')}</p></div>
      </div>
    </div>
  );
}

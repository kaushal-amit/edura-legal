'use client';
// Phase 11 — B1: Settings → Plan & billing → Plan: the current plan, a usage meter for each limit, the plans
// comparison with upgrade / downgrade (proration preview in the dialog), add-ons and the overage policy.
import { useState } from 'react';
import { confirmAsync } from '@/components/common/confirm';
import dynamic from 'next/dynamic';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CalendarClock, Package } from 'lucide-react';
import type { AddonDTO, BillingInterval, BillingOverviewDTO, OveragePolicy, PlanDTO, UsageMeterDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { BILLING_ROOT, date, money, num, useBillingOverview, usePlanCatalogue } from '@/lib/billing';
import { FEATURES_QUERY_KEY } from '@/lib/features';
import {
  Badge, Button, Card, CardBody, CardHeader, ErrorState, Notice, SegmentedControl, Select, SettingsCard, SettingsRow, SettingsSection, Skeleton, StatusDot,
  buttonVariants, type Tone,
} from '@/components/ui';
import { cn } from '@/lib/utils';
import { PlanCompare } from './PlanCompare';

const ChangePlanDialog = dynamic(() => import('./ChangePlanDialog'), { ssr: false });

export const STATUS_TONE: Record<string, Tone> = { trialing: 'info', active: 'positive', past_due: 'caution', canceled: 'negative' };

export function Meter({ m }: { m: UsageMeterDTO }) {
  const t = useTranslations('billingP11');
  const locale = useLocale();
  const pct = m.limit ? Math.min(100, Math.round((m.used / m.limit) * 100)) : 0;
  const tone = !m.limit ? 'bg-accent' : pct >= 100 ? 'bg-negative' : pct >= 80 ? 'bg-caution' : 'bg-accent';
  const digits = m.key === 'storage_gb' || m.key === 'credits' ? 1 : 0;
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-ui text-fg-muted">{m.key === 'credits' ? t('meters.credits') : t(`limits.${m.key}`)}</span>
        <span className="shrink-0 text-ui tabular-nums text-fg">
          {num(m.used, locale, digits)}<span className="text-fg-subtle"> / {m.limit == null ? t('compare.unlimited') : num(m.limit, locale)}</span>
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={m.limit ? pct : undefined}
        aria-label={m.key === 'credits' ? t('meters.credits') : t(`limits.${m.key}`)}>
        <div className={cn('h-full rounded-full transition-[width]', tone)} style={{ width: m.limit ? `${Math.max(pct, m.used > 0 ? 2 : 0)}%` : '0%' }} />
      </div>
    </div>
  );
}

function PlanSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true">
      <Skeleton className="h-36 w-full rounded-lg" />
      <div className="grid gap-4 sm:grid-cols-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
      <Skeleton className="h-64 w-full rounded-lg" />
    </div>
  );
}

export function PlanSection() {
  const t = useTranslations('billingP11');
  const locale = useLocale();
  const qc = useQueryClient();
  const overview = useBillingOverview();
  const catalogue = usePlanCatalogue();
  const [interval, setInterval] = useState<BillingInterval | null>(null);
  const [dialog, setDialog] = useState<{ planId?: string; seatsFull?: number } | null>(null);
  const refresh = () => { void qc.invalidateQueries({ queryKey: BILLING_ROOT }); void qc.invalidateQueries({ queryKey: FEATURES_QUERY_KEY }); };

  const cancel = useMutation({
    mutationFn: (resume: boolean) => api.post<BillingOverviewDTO>(resume ? '/billing/subscription/resume' : '/billing/subscription/cancel'),
    onSuccess: (o, resume) => { qc.setQueryData(['billing', 'overview'], o); refresh(); toast.success(resume ? t('plan.resumed') : t('plan.canceled')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const overage = useMutation({
    mutationFn: (overagePolicy: OveragePolicy) => api.put<BillingOverviewDTO>('/billing/subscription/overage-policy', { overagePolicy }),
    onSuccess: (o) => { qc.setQueryData(['billing', 'overview'], o); toast.success(t('overage.saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const header = <SettingsSection title={t('plan.title')} description={t('plan.description')}>{null}</SettingsSection>;
  if (overview.isLoading || catalogue.isLoading) return <div className="space-y-6">{header}<PlanSkeleton /></div>;
  if (overview.isError || !overview.data) return <div className="space-y-6">{header}<ErrorState description={errorMessage(overview.error)} onRetry={() => overview.refetch()} /></div>;
  const o = overview.data;
  const s = o.subscription;
  const plans = catalogue.data?.plans ?? [];
  const shownInterval = interval ?? s.interval;
  const contract = s.mode === 'contract';
  const periodLabel = s.status === 'trialing' ? t('plan.trialEnds', { date: date(s.trialEndsAt, locale) })
    : s.cancelAtPeriodEnd ? t('plan.endsOn', { date: date(s.currentPeriodEnd, locale) }) : t('plan.renewsOn', { date: date(s.currentPeriodEnd, locale) });

  const action = (p: PlanDTO) => {
    if (p.id === s.planId && (contract || s.status !== 'canceled')) {
      return contract ? <p className="text-xs text-fg-subtle">{t('plan.contractNote')}</p>
        : <Button variant="secondary" className="w-full" onClick={() => setDialog({ planId: p.id })}>{t('plan.changeSeats')}</Button>;
    }
    if (p.trial) return <p className="text-xs text-fg-subtle">{t('plan.trialOnce')}</p>;
    if (p.contactSales) return <a href="mailto:sales@edura.example?subject=Enterprise%20plan" className={buttonVariants({ variant: 'secondary', className: 'w-full' })}>{t('compare.contact')}</a>;
    const current = plans.find((x) => x.id === s.planId);
    const up = !current || p.pricing.fullSeatMonthCents >= current.pricing.fullSeatMonthCents || contract || s.status === 'trialing';
    return <Button variant={up ? 'primary' : 'secondary'} className="w-full" onClick={() => setDialog({ planId: p.id })}>{up ? t('plan.upgrade', { plan: p.name }) : t('plan.downgrade', { plan: p.name })}</Button>;
  };

  return (
    <div className="space-y-8">
      <SettingsSection title={t('plan.title')} description={t('plan.description')}>
        {o.access.state !== 'full' && (
          <Notice tone="critical" title={o.access.state === 'suspended' ? t('pill.suspended') : t('pill.readOnly')}>
            {o.access.state === 'suspended' ? t('pill.suspendedBody') : t(`pill.readOnlyBody.${o.access.reason ?? 'canceled'}`)}
          </Notice>
        )}
        {o.access.state === 'full' && s.status === 'past_due' && <Notice tone="warning" title={t('pill.pastDue')}>{t('pill.pastDueBody')}</Notice>}
        {s.pending && (
          <Notice tone="info" icon={<CalendarClock />} title={t('plan.pendingTitle')}
            action={<Button size="sm" variant="secondary" onClick={() => setDialog({ planId: s.planId, seatsFull: s.seatsFull ?? 1 })}>{t('plan.review')}</Button>}>
            {t('plan.pendingBody', { plan: s.pending.planName, date: date(s.pending.effectiveAt, locale), seats: s.pending.seatsFull ?? 0 })}
          </Notice>
        )}
        {s.cancelAtPeriodEnd && (
          <Notice tone="warning" title={t('plan.cancelScheduled', { date: date(s.currentPeriodEnd, locale) })}
            action={<Button size="sm" variant="secondary" loading={cancel.isPending} onClick={() => cancel.mutate(true)}>{t('plan.resume')}</Button>} />
        )}

        <Card>
          <CardBody className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-2xl">{s.planName}</h3>
                <StatusDot tone={STATUS_TONE[s.status] ?? 'neutral'} label={t(`status.${s.status}`)} />
                {contract && <Badge variant="outline">{t('plan.contract')}</Badge>}
              </div>
              <p className="mt-1 text-ui text-fg-muted">
                {contract ? t('plan.contractSummary') : t(`plan.summary.${s.interval}`, { amount: money(s.recurringCents, s.currency, locale) })}
                {' · '}{periodLabel}
              </p>
              <p className="mt-1 text-xs text-fg-subtle">
                {s.seatsFull == null ? t('plan.seatsUncounted') : t('plan.seatsSummary', { full: s.seatsFull, viewer: s.seatsViewer ?? 0 })}
                {' · '}{t(`support.${o.entitlements.supportTier}`)}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {!contract && s.status !== 'canceled' && s.status !== 'trialing' && !s.cancelAtPeriodEnd && (
                <Button variant="ghost" size="sm" loading={cancel.isPending} onClick={async () => { if (await confirmAsync(t('plan.cancelConfirm', { date: date(s.currentPeriodEnd, locale) }))) cancel.mutate(false); }}>
                  {t('plan.cancel')}
                </Button>
              )}
              {!contract && <Button size="sm" onClick={() => setDialog({ planId: s.status === 'trialing' ? 'team' : s.planId })}>{s.status === 'trialing' || s.status === 'canceled' ? t('plan.choosePlan') : t('plan.change')}</Button>}
            </div>
          </CardBody>
          <div className="grid gap-x-8 gap-y-4 border-t border-border p-4 sm:grid-cols-2 sm:p-5">
            {o.meters.map((m) => <Meter key={m.key} m={m} />)}
          </div>
        </Card>
      </SettingsSection>

      <SettingsSection title={t('compare.title')} description={t('compare.description')}
        actions={<SegmentedControl size="sm" value={shownInterval} onValueChange={(v) => setInterval(v as BillingInterval)} aria-label={t('change.interval')}
          options={[{ value: 'month', label: t('interval.month') }, { value: 'year', label: t('interval.yearSave') }]} />}>
        {catalogue.isError ? <ErrorState compact description={errorMessage(catalogue.error)} onRetry={() => catalogue.refetch()} />
          : <PlanCompare plans={plans} interval={shownInterval} currentPlanId={s.planId} action={action} />}
      </SettingsSection>

      {!contract && (
        <SettingsSection title={t('overage.title')} description={t('overage.description')}>
          <SettingsCard>
            <SettingsRow label={t('overage.label')} description={t(`overage.${s.overagePolicy}Hint`)} htmlFor="overage-policy">
              <Select id="overage-policy" className="w-full text-base sm:w-56 sm:text-ui" value={s.overagePolicy} disabled={overage.isPending}
                onChange={(e) => overage.mutate(e.target.value as OveragePolicy)}>
                <option value="block">{t('overage.block')}</option>
                <option value="allow_and_bill">{t('overage.allow_and_bill')}</option>
              </Select>
            </SettingsRow>
          </SettingsCard>
        </SettingsSection>
      )}

      <AddonsCard overview={o} addons={catalogue.data?.addons ?? []} onChanged={refresh} />

      {dialog && (
        <ChangePlanDialog open onOpenChange={(v) => { if (!v) setDialog(null); }} plans={plans} subscription={s}
          initialPlanId={dialog.planId} initialSeatsFull={dialog.seatsFull} />
      )}
    </div>
  );
}

function AddonsCard({ overview, addons, onChanged }: { overview: BillingOverviewDTO; addons: AddonDTO[]; onChanged: () => void }) {
  const t = useTranslations('billingP11');
  const locale = useLocale();
  const s = overview.subscription;
  const buy = useMutation({
    mutationFn: (addonId: string) => api.post('/billing/addons', { addonId, quantity: 1 }),
    onSuccess: () => { onChanged(); toast.success(t('addons.bought')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/billing/addons/${id}`),
    onSuccess: () => { onChanged(); toast.success(t('addons.removed')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const active = overview.addons.filter((a) => a.status === 'active' && a.kind !== 'credits');
  const blocked = s.status === 'trialing' || s.status === 'canceled';
  const offered = addons.filter((a) => (!a.plans.length || a.plans.includes(s.planId)) && !(a.kind === 'credits' && overview.credits.unlimited));
  return (
    <SettingsSection title={t('addons.title')} description={blocked ? t('addons.needPlan') : t('addons.description')}>
      <Card>
        <CardHeader title={t('addons.available')} />
        <CardBody className="divide-y divide-border p-0">
          {offered.length === 0 && <p className="px-4 py-4 text-ui text-fg-subtle">{t('addons.none')}</p>}
          {offered.map((a) => {
            const mine = active.find((x) => x.addonId === a.id);
            return (
              <div key={a.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center">
                <Package className="hidden h-4 w-4 shrink-0 text-fg-subtle sm:block" />
                <div className="min-w-0 flex-1">
                  <p className="text-ui font-medium text-fg">{t.has(`addonNames.${a.id}`) ? t(`addonNames.${a.id}`) : a.name}</p>
                  <p className="text-xs leading-relaxed text-fg-muted">{t.has(`addonDescriptions.${a.id}`) ? t(`addonDescriptions.${a.id}`) : a.description}</p>
                </div>
                <span className="shrink-0 text-ui tabular-nums text-fg-muted">
                  {money(a.priceCents, overview.subscription.currency, locale)}{a.recurring ? ` ${t('addons.perMonth')}` : ''}
                </span>
                {mine
                  ? <Button size="sm" variant="ghost" loading={remove.isPending && remove.variables === mine.id} onClick={() => remove.mutate(mine.id)}>{t('addons.remove')}</Button>
                  : <Button size="sm" variant="secondary" disabled={blocked} loading={buy.isPending && buy.variables === a.id} onClick={() => buy.mutate(a.id)}>{t('addons.buy')}</Button>}
              </div>
            );
          })}
        </CardBody>
      </Card>
    </SettingsSection>
  );
}

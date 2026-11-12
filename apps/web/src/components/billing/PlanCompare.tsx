'use client';
// Phase 11 — B1: the plans comparison, used by /pricing (signed out) and Settings → Plan & billing.
// Cards on phones; a feature table below them from `md` (it scrolls inside its own container if needed).
import { useLocale, useTranslations } from 'next-intl';
import { Check, Minus } from 'lucide-react';
import { LIMIT_KEYS, PLAN_CAPABILITIES, type BillingInterval, type LimitKey, type PlanDTO } from '@edura/shared';
import { money, num } from '@/lib/billing';
import { Badge, Card, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { cn } from '@/lib/utils';
import { GATED_FEATURES } from './UpgradePrompt';

/** Monthly-equivalent price per full seat for the chosen interval. */
export function seatPrice(p: PlanDTO, interval: BillingInterval): number {
  return interval === 'year' ? Math.round((p.pricing.fullSeatMonthCents * p.pricing.annualMonths) / 12) : p.pricing.fullSeatMonthCents;
}

export function PlanCompare({ plans, interval, currentPlanId, action }: {
  plans: PlanDTO[];
  interval: BillingInterval;
  currentPlanId?: string | null;
  /** The call to action under each plan (choose / contact us / current). */
  action: (p: PlanDTO) => React.ReactNode;
}) {
  const t = useTranslations('billingP11');
  const locale = useLocale();
  const shown = plans.filter((p) => p.public);
  const limitCell = (p: PlanDTO, k: LimitKey) => {
    const v = p.entitlements.limits[k];
    return v == null ? t('compare.unlimited') : num(v, locale);
  };
  const credits = (p: PlanDTO) => p.entitlements.unlimitedCredits ? t('compare.unlimited')
    : p.pricing.creditsPerFullSeat ? t('compare.creditsPerSeat', { n: num(p.pricing.creditsPerFullSeat, locale) }) : num(p.pricing.creditsBase, locale);
  const yes = (on: boolean) => on
    ? <Check className="ml-auto h-4 w-4 text-positive" aria-label={t('compare.included')} />
    : <Minus className="ml-auto h-4 w-4 text-fg-subtle" aria-label={t('compare.notIncluded')} />;

  return (
    <div className="space-y-6">
      <div className={cn('grid gap-3 sm:grid-cols-2', shown.length >= 4 ? 'xl:grid-cols-4' : 'lg:grid-cols-3')}>
        {shown.map((p) => {
          const current = p.id === currentPlanId;
          return (
            <Card key={p.id} className={cn('flex flex-col p-5', current && 'border-accent ring-1 ring-accent/30')}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-xl">{p.name}</h3>
                {current ? <Badge tone="accent">{t('compare.current')}</Badge> : p.trial ? <Badge>{t('compare.trialDays', { days: p.pricing.trialDays })}</Badge> : null}
              </div>
              <p className="mt-1 min-h-[40px] text-ui leading-relaxed text-fg-muted">{t.has(`planDescriptions.${p.id}`) ? t(`planDescriptions.${p.id}`) : p.description}</p>
              <div className="mt-4">
                {p.trial ? <span className="text-2xl font-semibold tabular-nums">{t('compare.free')}</span>
                  : p.contactSales ? <span className="text-2xl font-semibold">{t('compare.custom')}</span>
                    : (
                      <>
                        <span className="text-2xl font-semibold tabular-nums">{money(seatPrice(p, interval), p.pricing.currency, locale)}</span>
                        <span className="ml-1 text-xs text-fg-subtle">{t('compare.perSeatMonth')}</span>
                        {interval === 'year' && <p className="text-xs text-fg-subtle">{t('compare.billedYearly')}</p>}
                      </>
                    )}
              </div>
              <ul className="mt-4 flex-1 space-y-1.5 text-ui text-fg-muted">
                <li>{p.entitlements.limits.seats_full == null ? t('compare.seatsUnlimited') : t('compare.seatsLine', { n: limitCell(p, 'seats_full') })}</li>
                <li>{p.entitlements.unlimitedCredits ? t('compare.creditsUnlimited') : t('compare.creditsLine', { n: credits(p) })}</li>
                <li>{p.entitlements.limits.storage_gb == null ? t('compare.storageUnlimited') : t('compare.storageLine', { n: limitCell(p, 'storage_gb') })}</li>
                <li>{t(`support.${p.entitlements.supportTier}`)}</li>
              </ul>
              <div className="mt-5">{action(p)}</div>
            </Card>
          );
        })}
      </div>

      <TableContainer className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[38%]">{t('compare.feature')}</TableHead>
              {shown.map((p) => <TableHead key={p.id} numeric>{p.name}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>{t('compare.credits')}</TableCell>
              {shown.map((p) => <TableCell key={p.id} numeric>{credits(p)}</TableCell>)}
            </TableRow>
            {LIMIT_KEYS.map((k) => (
              <TableRow key={k}>
                <TableCell>{t(`limits.${k}`)}</TableCell>
                {shown.map((p) => <TableCell key={p.id} numeric>{limitCell(p, k)}</TableCell>)}
              </TableRow>
            ))}
            {PLAN_CAPABILITIES.map((c) => (
              <TableRow key={c}>
                <TableCell>{t(`capabilities.${c}`)}</TableCell>
                {shown.map((p) => <TableCell key={p.id} numeric>{yes(p.entitlements.capabilities[c])}</TableCell>)}
              </TableRow>
            ))}
            {GATED_FEATURES.filter((f) => f !== 'public_api').map((f) => (
              <TableRow key={f}>
                <TableCell>{t(`features.${f}`)}</TableCell>
                {shown.map((p) => <TableCell key={p.id} numeric>{yes(p.entitlements.features[f] !== false)}</TableCell>)}
              </TableRow>
            ))}
            <TableRow>
              <TableCell>{t('compare.support')}</TableCell>
              {shown.map((p) => <TableCell key={p.id} numeric>{t(`supportShort.${p.entitlements.supportTier}`)}</TableCell>)}
            </TableRow>
          </TableBody>
        </Table>
      </TableContainer>
    </div>
  );
}

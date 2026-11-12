'use client';
// Phase 11 — B1: upgrade prompts.
//  - <UpgradePrompt feature="public_api" /> inline, where a plan-gated feature would be.
//  - <UpgradePromptHost /> (in the app shell) opens a dialog whenever an action is refused by the plan (HTTP 402 with
//    a billing code, broadcast by the API client). Background reads (GET) never open it: the status pill covers those.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Sparkles } from 'lucide-react';
import type { BillingErrorDetails, FeatureKey, PlanCapability } from '@edura/shared';
import { isAdminRole, useMe } from '@/lib/hooks';
import { BILLING_LIMIT_EVENT, parseBillingLimit, usePlanCatalogue, type BillingLimitEventDetail } from '@/lib/billing';
import { Button, Card, Dialog, DialogContent, buttonVariants } from '@/components/ui';
import { cn } from '@/lib/utils';

export const GATED_FEATURES = ['public_api', 'dms_agent', 'office_editing', 'outlook_agents', 'vault_organise'] as const;
type Tr = ReturnType<typeof useTranslations>;

/** One sentence explaining a refusal, in the UI language. */
export function describeRefusal(t: Tr, d: BillingErrorDetails): { title: string; body: string } {
  switch (d.code) {
    case 'plan_feature':
      return {
        title: t('prompt.featureTitle'),
        body: d.feature && (GATED_FEATURES as readonly string[]).includes(d.feature) ? t('prompt.featureNamed', { feature: t(`features.${d.feature as (typeof GATED_FEATURES)[number]}`) }) : t('prompt.featureBody'),
      };
    case 'plan_capability':
      return { title: t('prompt.featureTitle'), body: t('prompt.featureNamed', { feature: t(`capabilities.${(d.capability ?? 'api_access') as PlanCapability}`) }) };
    case 'plan_limit':
      return {
        title: t('prompt.limitTitle'),
        body: t('prompt.limitBody', { limit: t(`limits.${d.limit ?? 'projects'}`), used: d.used ?? 0, max: d.max ?? 0 }),
      };
    case 'credits_exhausted':
      return { title: t('prompt.creditsTitle'), body: t('prompt.creditsBody') };
    case 'subscription_read_only':
      return { title: t('prompt.readOnlyTitle'), body: t(`prompt.readOnly.${d.reason ?? 'canceled'}`) };
    case 'subscription_suspended':
    default:
      return { title: t('prompt.suspendedTitle'), body: t('prompt.suspendedBody') };
  }
}

function useSuggestedName(planId: string | null | undefined): string | null {
  const plans = usePlanCatalogue();
  if (!planId) return null;
  return plans.data?.plans.find((p) => p.id === planId)?.name ?? null;
}

/** Inline prompt shown in place of a plan-gated feature. */
export function UpgradePrompt({ feature, capability, className }: { feature?: FeatureKey; capability?: PlanCapability; className?: string }) {
  const t = useTranslations('billingP11');
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const named = feature && (GATED_FEATURES as readonly string[]).includes(feature)
    ? t(`features.${feature as (typeof GATED_FEATURES)[number]}`) : capability ? t(`capabilities.${capability}`) : null;
  return (
    <Card className={cn('flex flex-col items-start gap-3 p-5 sm:flex-row sm:items-center', className)}>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent"><Sparkles className="h-4 w-4" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-ui font-medium text-fg">{t('prompt.featureTitle')}</p>
        <p className="mt-0.5 text-ui leading-relaxed text-fg-muted">{named ? t('prompt.featureNamed', { feature: named }) : t('prompt.featureBody')} {admin ? '' : t('prompt.askAdmin')}</p>
      </div>
      {admin && <Link href="/settings?tab=plan" className={buttonVariants({ size: 'sm' })}>{t('prompt.seePlans')}</Link>}
    </Card>
  );
}

/** App-wide: opens a dialog when an action is refused by the plan. */
export function UpgradePromptHost() {
  const t = useTranslations('billingP11');
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<BillingErrorDetails | null>(null);
  const last = useRef<{ code: string; at: number } | null>(null);
  const suggested = useSuggestedName(open ? details?.suggestedPlanId : null);

  useEffect(() => {
    const on = (e: Event) => {
      const parsed = parseBillingLimit((e as CustomEvent<BillingLimitEventDetail>).detail);
      if (!parsed || parsed.method === 'GET') return;
      const now = Date.now();
      if (last.current && last.current.code === parsed.details.code && now - last.current.at < 3000) return;
      last.current = { code: parsed.details.code, at: now };
      setDetails(parsed.details);
      setOpen(true);
    };
    window.addEventListener(BILLING_LIMIT_EVENT, on);
    return () => window.removeEventListener(BILLING_LIMIT_EVENT, on);
  }, []);

  if (!details) return null;
  const { title, body } = describeRefusal(t, details);
  const target = details.code === 'credits_exhausted' ? '/settings?tab=credits' : '/settings?tab=plan';
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        title={title}
        description={body}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>{t('prompt.notNow')}</Button>
            {admin && <Link href={target} onClick={() => setOpen(false)} className={buttonVariants({})}>{details.code === 'credits_exhausted' ? t('prompt.addCredits') : t('prompt.seePlans')}</Link>}
          </>
        )}
      >
        <div className="flex items-start gap-3 rounded-lg bg-surface-sunken p-3">
          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
          <p className="text-ui leading-relaxed text-fg-muted">
            {suggested ? t('prompt.suggested', { plan: suggested }) : null} {admin ? t('prompt.adminHint') : t('prompt.askAdmin')}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

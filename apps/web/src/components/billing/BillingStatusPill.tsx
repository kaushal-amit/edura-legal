'use client';
// Phase 11 — B1: workspace billing state as a compact top-bar pill (like the demo-mode and email pills).
// Everyone sees "read only" and "suspended" (they explain refused actions); owners and admins also see trial days
// left, an overdue payment and low credits, with a link to the right Plan & billing tab.
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Clock, Coins, Lock } from 'lucide-react';
import { isAdminRole, useMe } from '@/lib/hooks';
import { useBillingStatus } from '@/lib/billing';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui';
import { cn } from '@/lib/utils';

type Kind = 'suspended' | 'readOnly' | 'pastDue' | 'trial' | 'creditsLow';

export function BillingStatusPill() {
  const t = useTranslations('billingP11.pill');
  const me = useMe();
  const role = me.data?.role;
  const status = useBillingStatus(!!role && role !== 'guest');
  const s = status.data;
  if (!s) return null;
  const admin = isAdminRole(role);
  let kind: Kind | null = null;
  if (s.access === 'suspended') kind = 'suspended';
  else if (s.access === 'read_only') kind = 'readOnly';
  else if (admin && s.status === 'past_due') kind = 'pastDue';
  else if (admin && s.status === 'trialing' && s.trialDaysLeft != null) kind = 'trial';
  else if (admin && s.creditsLow) kind = 'creditsLow';
  if (!kind) return null;

  const critical = kind === 'suspended' || kind === 'readOnly';
  const Icon = kind === 'trial' ? Clock : kind === 'creditsLow' ? Coins : critical ? Lock : AlertTriangle;
  const label = kind === 'trial' ? t('trial', { days: s.trialDaysLeft ?? 0 }) : t(kind);
  const tab = kind === 'pastDue' ? 'invoices' : kind === 'creditsLow' ? 'credits' : 'plan';
  const body = kind === 'readOnly' ? t(`readOnlyBody.${s.reason ?? 'canceled'}`) : t(`${kind}Body`, { days: s.trialDaysLeft ?? 0 });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="status"
          aria-label={label}
          className={cn(
            'mr-1 inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors',
            critical ? 'border-negative/30 bg-negative-soft text-negative hover:border-negative/50'
              : kind === 'trial' ? 'border-info/30 bg-info-soft text-info hover:border-info/50'
                : 'border-caution/30 bg-caution-soft text-caution hover:border-caution/50',
          )}
        >
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="max-sm:sr-only">{label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(340px,calc(100vw-32px))] p-4">
        <p className="text-ui font-medium text-fg">{label}</p>
        <p className="mt-1 text-ui leading-relaxed text-fg-muted">{body}</p>
        {admin
          ? <Link href={`/settings?tab=${tab}`} className="mt-3 inline-flex text-ui font-medium text-accent underline-offset-2 hover:underline">{t('open')}</Link>
          : <p className="mt-2 text-xs text-fg-subtle">{t('askAdmin')}</p>}
      </PopoverContent>
    </Popover>
  );
}

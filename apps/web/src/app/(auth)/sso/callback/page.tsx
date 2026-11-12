'use client';
import { Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import type { SsoErrorCode } from '@edura/shared';
import { Skeleton } from '@/components/ui';

const ERRORS: Record<SsoErrorCode, true> = {
  not_configured: true, disabled: true, invalid_response: true, no_email: true, domain_not_allowed: true, not_provisioned: true, deactivated: true, server_error: true,
};

const TEST_OUTCOMES: Record<string, true> = { existing: true, jit_membership: true, jit_user: true };

function Callback() {
  const t = useTranslations('auth.sso');
  const params = useSearchParams();
  const error = params.get('error') as SsoErrorCode | null;
  const isTest = params.get('test') === 'ok' || params.get('test') === '1';
  const outcome = params.get('outcome') ?? '';

  if (!error && isTest) {
    return (
      <div className="flex flex-col gap-4">
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-positive-soft text-positive"><CircleCheck className="h-5 w-5" /></span>
        <div>
          <h1 className="font-display text-[28px]">{t('testPassed')}</h1>
          <p className="mt-1.5 text-sm text-fg-muted">{TEST_OUTCOMES[outcome] ? t(`outcomes.${outcome}`) : t('outcomes.default')} {t('noOneSignedIn')}</p>
        </div>
        <p className="text-[13px] text-fg-muted">{t.rich('closeTab', { link: (chunks) => <Link href="/settings?tab=identity" className="font-medium text-accent underline-offset-2 hover:underline">{chunks}</Link> })}</p>
      </div>
    );
  }

  const code: SsoErrorCode = error && ERRORS[error] ? error : 'server_error';
  return (
    <div className="flex flex-col gap-4">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-negative-soft text-negative"><TriangleAlert className="h-5 w-5" /></span>
      <div>
        {isTest && <p className="mb-1 text-xs font-medium uppercase tracking-wide text-fg-subtle">{t('testLabel')}</p>}
        <h1 className="font-display text-[28px]">{t(`errors.${code}.title`)}</h1>
        <p className="mt-1.5 text-sm text-fg-muted">{t(`errors.${code}.body`)}</p>
      </div>
      <Link
        href="/login"
        className="inline-flex h-11 items-center justify-center rounded-[var(--radius)] bg-accent px-5 text-sm font-medium text-accent-fg hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        {t('backToSignIn')}
      </Link>
    </div>
  );
}

export default function SsoCallbackPage() {
  return (
    <Suspense fallback={<Skeleton className="h-40 w-full" />}>
      <Callback />
    </Suspense>
  );
}

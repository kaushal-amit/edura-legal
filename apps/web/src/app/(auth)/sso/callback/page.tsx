'use client';
import { Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import type { SsoErrorCode } from '@edura/shared';
import { Skeleton } from '@/components/ui';

const ERRORS: Record<SsoErrorCode, { title: string; body: string }> = {
  not_configured: { title: 'SSO is not set up', body: 'This workspace has no single sign-on configuration. Sign in with your password or ask your administrator.' },
  disabled: { title: 'SSO is turned off', body: 'Single sign-on is currently disabled for this workspace. Sign in with your password or ask your administrator.' },
  invalid_response: { title: 'We couldn’t verify your sign-in', body: 'The response from your identity provider was invalid, expired or already used. Try signing in again.' },
  no_email: { title: 'No email address received', body: 'Your identity provider did not send an email address. Your administrator needs to map the email attribute or NameID.' },
  domain_not_allowed: { title: 'Email domain not allowed', body: 'Your email domain is not one of the domains this workspace accepts through single sign-on.' },
  not_provisioned: { title: 'No access yet', body: 'Your account has not been provisioned for this workspace. Ask your administrator to give you access.' },
  deactivated: { title: 'Account deactivated', body: 'Your account has been deactivated. Contact your workspace administrator.' },
  server_error: { title: 'Sign-in failed', body: 'Something went wrong while signing you in. Try again in a moment.' },
};

const TEST_OUTCOMES: Record<string, string> = {
  existing: 'The response was valid and the person is already a member of this workspace.',
  jit_membership: 'The response was valid. The person has an Edura account and would be added to this workspace on first sign-in.',
  jit_user: 'The response was valid. A new account would be created for this person on first sign-in.',
};

function Callback() {
  const params = useSearchParams();
  const error = params.get('error') as SsoErrorCode | null;
  const isTest = params.get('test') === 'ok' || params.get('test') === '1';
  const outcome = params.get('outcome') ?? '';

  if (!error && isTest) {
    return (
      <div className="flex flex-col gap-4">
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-positive-soft text-positive"><CircleCheck className="h-5 w-5" /></span>
        <div>
          <h1 className="font-display text-[28px]">SSO test passed</h1>
          <p className="mt-1.5 text-sm text-fg-muted">{TEST_OUTCOMES[outcome] ?? 'The identity provider’s response was valid.'} No one was signed in by this test.</p>
        </div>
        <p className="text-[13px] text-fg-muted">You can close this tab and return to <Link href="/settings?tab=identity" className="font-medium text-accent underline-offset-2 hover:underline">SSO settings</Link>.</p>
      </div>
    );
  }

  const info = (error && ERRORS[error]) || ERRORS.server_error;
  return (
    <div className="flex flex-col gap-4">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-negative-soft text-negative"><TriangleAlert className="h-5 w-5" /></span>
      <div>
        {isTest && <p className="mb-1 text-xs font-medium uppercase tracking-wide text-fg-subtle">SSO test</p>}
        <h1 className="font-display text-[28px]">{info.title}</h1>
        <p className="mt-1.5 text-sm text-fg-muted">{info.body}</p>
      </div>
      <Link
        href="/login"
        className="inline-flex h-11 items-center justify-center rounded-[var(--radius)] bg-accent px-5 text-sm font-medium text-accent-fg hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        Back to sign in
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

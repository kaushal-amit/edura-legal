'use client';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { isMfaChallenge, type LoginResultDTO, type LoginMfaChallengeDTO, type MeDTO, type RegionDirectoryDTO, type SsoDiscoverDTO } from '@edura/shared';
import { ApiError, api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Input, Notice } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
// Phase 8 — S: the second-factor step loads only after a correct password asks for it.
const MfaStep = dynamic(() => import('@/components/security-p8/MfaStep').then((m) => m.MfaStep), { ssr: false });
// Phase 11 — B5: multi-region deployments ask for the email first (and may send the person to another region).
const RegionEmailStep = dynamic(() => import('@/components/guardrails-p11/RegionEmailStep').then((m) => m.RegionEmailStep), { ssr: false });

/** Only same-origin paths are accepted as a post-login destination. */
function safeNext(): string {
  const next = new URLSearchParams(window.location.search).get('next');
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}

const emailSchema = z.string().trim().min(1).email();
const passwordSchema = z.object({ email: emailSchema, password: z.string().min(1) });
const ssoSchema = z.object({ email: emailSchema });
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Mode = 'password' | 'sso';
type Brand = { message: string; name: string | null; email: string };

export default function LoginPage() {
  const qc = useQueryClient();
  const [mode, setMode] = useState<Mode>('password');
  const [email, setEmail] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  // Phase 8 — S: second factor (verify or enrol) after a correct password.
  const [challenge, setChallenge] = useState<LoginMfaChallengeDTO | null>(null);
  // Phase 11 — B5: single-region deployments (the default) skip this step entirely.
  const directory = useQuery({ queryKey: ['regions', 'directory'], queryFn: () => api.get<RegionDirectoryDTO>('/regions/directory'), staleTime: 10 * 60_000, retry: false });
  // A person sent here by another region's sign-in page has already been through the email step.
  const [regionDone, setRegionDone] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('region'));
  const t11 = useTranslations('guardrailsP11.login');

  if (directory.data?.multiRegion && !regionDone && !challenge) {
    return <RegionEmailStep directory={directory.data} email={email} next={safeNext()} onLocal={(e) => { setEmail(e); setRegionDone(true); }} />;
  }
  // Arrived from another region's sign-in page.
  const from = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('region') : null;
  const fromLabel = from ? directory.data?.regions.find((r) => r.id === from)?.label ?? from.toUpperCase() : null;
  const regionNotice = fromLabel && directory.data?.multiRegion ? t11('redirectedFrom', { region: fromLabel }) : null;

  if (challenge) {
    return (
      <MfaStep
        challenge={challenge}
        onDone={(me: MeDTO) => { qc.setQueryData(['me'], me); window.location.assign(safeNext()); }}
        onRestart={(message) => { setChallenge(null); setStartError(message ?? null); }}
      />
    );
  }
  const common = { email, setEmail, notice: notice ?? regionNotice, startError };
  return mode === 'sso'
    ? <SsoForm {...common} onUsePassword={() => { setMode('password'); setNotice(null); }} />
    : (
      <PasswordForm
        {...common}
        onChallenge={setChallenge}
        onEnforcedSso={(message) => { setMode('sso'); setNotice(message); }}
        onUseSso={() => { setMode('sso'); setNotice(null); }}
      />
    );
}

interface CommonProps { email: string; setEmail: (v: string) => void; notice: string | null; startError: string | null }

/** Phase 7: the workspace's sign-in message, looked up once the email is entered (SSO domains only). */
function useSignInMessage() {
  const [brand, setBrand] = useState<Brand | null>(null);
  async function lookUp(raw: string) {
    const value = raw.trim();
    if (!EMAIL_RE.test(value) || brand?.email === value) return;
    try {
      const r = await api.post<SsoDiscoverDTO>('/auth/sso/discover', { email: value });
      setBrand(r.loginMessage ? { message: r.loginMessage, name: r.workspaceName ?? null, email: value } : null);
    } catch { setBrand(null); }
  }
  return { brand, lookUp };
}

function Alerts({ brand, email, notice, startError }: { brand: Brand | null; email: string; notice: string | null; startError: string | null }) {
  return (
    <>
      {brand && brand.email === email.trim() && (
        <Notice tone="neutral" role="note" title={brand.name ?? undefined}>
          <span className="whitespace-pre-line">{brand.message}</span>
        </Notice>
      )}
      {notice && <Notice tone="info">{notice}</Notice>}
      {startError && <Notice tone="critical">{startError}</Notice>}
    </>
  );
}

function PasswordForm({ email, setEmail, notice, startError, onChallenge, onEnforcedSso, onUseSso }: CommonProps & {
  onChallenge: (c: LoginMfaChallengeDTO) => void; onEnforcedSso: (message: string) => void; onUseSso: () => void;
}) {
  const qc = useQueryClient();
  const t = useTranslations('auth.login');
  const t8 = useTranslations('securityP8.login');
  const form = useZodForm(passwordSchema, { defaultValues: { email, password: '' } });
  const { brand, lookUp } = useSignInMessage();

  async function submit(v: z.output<typeof passwordSchema>) {
    setEmail(v.email);
    try {
      const result = await api.post<LoginResultDTO>('/auth/login', v);
      if (isMfaChallenge(result)) {
        form.resetField('password');
        onChallenge(result);
        return;
      }
      qc.setQueryData(['me'], result);
      window.location.assign(safeNext());
      await new Promise(() => {}); // keep the button busy while the browser navigates
    } catch (err) {
      // Enforced SSO: switch to the SSO flow and explain why.
      if (err instanceof ApiError && err.status === 403 && /single sign-on/i.test(err.message)) onEnforcedSso(err.message);
      else form.setError('root', { message: errorMessage(err) });
    }
  }

  return (
    <Form form={form} onSubmit={submit} className="flex flex-col gap-4">
      <div className="mb-2">
        <h1 className="font-display text-3xl">{t('title')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t('subtitle')}</p>
      </div>
      <FormField form={form} name="email" label={t('email')} required>
        {(f) => (
          <Input type="email" autoComplete="email" inputMode="email" autoFocus {...f}
            onBlur={(e) => { void f.onBlur(e); void lookUp(e.target.value); }}
            onChange={(e) => { setEmail(e.target.value); void f.onChange(e); }} />
        )}
      </FormField>
      <FormField form={form} name="password" label={t('password')} required>
        {(f) => <Input type="password" autoComplete="current-password" {...f} />}
      </FormField>
      <Link href="/forgot-password" className="-mt-2 self-end text-ui font-medium text-accent underline-offset-2 hover:underline">
        {t8('forgot')}
      </Link>
      <Alerts brand={brand} email={form.watch('email')} notice={notice} startError={startError} />
      <FormRootError form={form} />
      <SubmitButton form={form} size="lg" className="mt-1 justify-center">{t('signIn')}</SubmitButton>
      <div className="flex items-center gap-3 text-xs text-fg-subtle" aria-hidden>
        <span className="h-px flex-1 bg-border" /> {t('or')} <span className="h-px flex-1 bg-border" />
      </div>
      <Button type="button" variant="outline" size="lg" className="justify-center" onClick={onUseSso}>
        <KeyRound className="h-4 w-4" /> {t('continueSso')}
      </Button>
      <p className="text-center text-ui text-fg-muted">
        {t('newTo')}{' '}
        <Link href="/signup" className="font-medium text-accent underline-offset-2 hover:underline">{t('createWorkspace')}</Link>
      </p>
    </Form>
  );
}

function SsoForm({ email, setEmail, notice, startError, onUsePassword }: CommonProps & { onUsePassword: () => void }) {
  const t = useTranslations('auth.login');
  const form = useZodForm(ssoSchema, { defaultValues: { email } });
  const { brand, lookUp } = useSignInMessage();

  async function submit(v: z.output<typeof ssoSchema>) {
    setEmail(v.email);
    try {
      const { ssoUrl } = await api.post<SsoDiscoverDTO>('/auth/sso/discover', v);
      if (!ssoUrl) {
        form.setError('root', { message: t('ssoNotConfigured') });
        return;
      }
      const url = new URL(ssoUrl, window.location.href);
      url.searchParams.set('next', safeNext());
      window.location.assign(url.toString());
      await new Promise(() => {});
    } catch (err) {
      form.setError('root', { message: errorMessage(err) });
    }
  }

  return (
    <Form form={form} onSubmit={submit} className="flex flex-col gap-4">
      <div className="mb-2">
        <h1 className="font-display text-3xl">{t('ssoTitle')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t('ssoBody')}</p>
      </div>
      <FormField form={form} name="email" label={t('email')} required>
        {(f) => (
          <Input type="email" autoComplete="email" inputMode="email" autoFocus {...f}
            onBlur={(e) => { void f.onBlur(e); void lookUp(e.target.value); }}
            onChange={(e) => { setEmail(e.target.value); void f.onChange(e); }} />
        )}
      </FormField>
      <Alerts brand={brand} email={form.watch('email')} notice={notice} startError={startError} />
      <FormRootError form={form} />
      <SubmitButton form={form} size="lg" className="mt-1 justify-center"><KeyRound className="h-4 w-4" /> {t('continue')}</SubmitButton>
      <button
        type="button" onClick={onUsePassword}
        className="self-center rounded text-ui font-medium text-accent underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        {t('usePassword')}
      </button>
    </Form>
  );
}

'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { isMfaChallenge, type LoginResultDTO, type LoginMfaChallengeDTO, type MeDTO, type SsoDiscoverDTO } from '@edura/shared';
import { ApiError, api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Field, Input } from '@/components/ui';
import { MfaStep } from '@/components/security-p8/MfaStep'; // Phase 8 — S

/** Only same-origin paths are accepted as a post-login destination. */
function safeNext(): string {
  const next = new URLSearchParams(window.location.search).get('next');
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}

export default function LoginPage() {
  const qc = useQueryClient();
  const t8 = useTranslations('securityP8.login');
  const [mode, setMode] = useState<'password' | 'sso'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Phase 8 — S: second factor (verify or enrol) after a correct password.
  const [challenge, setChallenge] = useState<LoginMfaChallengeDTO | null>(null);
  // Phase 7: the workspace's sign-in message, looked up once the email is entered (SSO domains only).
  const [brand, setBrand] = useState<{ message: string; name: string | null; email: string } | null>(null);
  async function lookUpMessage() {
    const value = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) || brand?.email === value) return;
    try {
      const r = await api.post<SsoDiscoverDTO>('/auth/sso/discover', { email: value });
      setBrand(r.loginMessage ? { message: r.loginMessage, name: r.workspaceName ?? null, email: value } : null);
    } catch { setBrand(null); }
  }
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const result = await api.post<LoginResultDTO>('/auth/login', { email: email.trim(), password });
      if (isMfaChallenge(result)) {
        setPassword('');
        setChallenge(result);
        setLoading(false);
        return;
      }
      qc.setQueryData(['me'], result);
      window.location.assign(safeNext());
    } catch (err) {
      // Enforced SSO: switch to the SSO flow and explain why.
      if (err instanceof ApiError && err.status === 403 && /single sign-on/i.test(err.message)) {
        setMode('sso');
        setPassword('');
        setNotice(err.message);
      } else {
        setError(errorMessage(err));
      }
      setLoading(false);
    }
  }

  async function continueWithSso(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const { ssoUrl } = await api.post<SsoDiscoverDTO>('/auth/sso/discover', { email: email.trim() });
      if (!ssoUrl) {
        setError('Single sign-on is not set up for this email domain. Sign in with your password, or ask your administrator.');
        setLoading(false);
        return;
      }
      const url = new URL(ssoUrl, window.location.href);
      url.searchParams.set('next', safeNext());
      window.location.assign(url.toString());
    } catch (err) {
      setError(errorMessage(err));
      setLoading(false);
    }
  }

  function switchMode(next: 'password' | 'sso') {
    setMode(next);
    setError(null);
    setNotice(null);
  }

  const emailField = (
    <Field label="Work email" htmlFor="email">
      <Input id="email" type="email" autoComplete="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} onBlur={() => void lookUpMessage()} />
    </Field>
  );
  const alerts = (
    <>
      {brand && brand.email === email.trim() && (
        <div role="note" className="rounded-md border border-border bg-surface-2 px-3 py-2 text-[13px] text-fg">
          {brand.name && <p className="mb-0.5 font-medium">{brand.name}</p>}
          <p className="whitespace-pre-line">{brand.message}</p>
        </div>
      )}
      {notice && <p role="status" className="rounded-md bg-accent-soft px-3 py-2 text-[13px] text-fg">{notice}</p>}
      {error && <p role="alert" className="rounded-md bg-negative-soft px-3 py-2 text-[13px] text-negative">{error}</p>}
    </>
  );

  if (challenge) {
    return (
      <MfaStep
        challenge={challenge}
        onDone={(me: MeDTO) => { qc.setQueryData(['me'], me); window.location.assign(safeNext()); }}
        onRestart={(message) => { setChallenge(null); setError(message ?? null); }}
      />
    );
  }

  if (mode === 'sso') {
    return (
      <form onSubmit={continueWithSso} className="flex flex-col gap-4" noValidate>
        <div className="mb-2">
          <h1 className="font-display text-[28px]">Sign in with SSO</h1>
          <p className="mt-1.5 text-sm text-fg-muted">Enter your work email and we’ll send you to your organisation’s identity provider.</p>
        </div>
        {emailField}
        {alerts}
        <Button type="submit" size="lg" loading={loading} disabled={!validEmail} className="mt-1 justify-center">
          <KeyRound className="h-4 w-4" /> Continue
        </Button>
        <button
          type="button"
          onClick={() => switchMode('password')}
          className="self-center rounded text-[13px] font-medium text-accent underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          Use a password instead
        </button>
      </form>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-2">
        <h1 className="font-display text-[28px]">Sign in</h1>
        <p className="mt-1.5 text-sm text-fg-muted">Welcome back. Enter your details to continue.</p>
      </div>
      {emailField}
      <Field label="Password" htmlFor="password">
        <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Link href="/forgot-password" className="-mt-2 self-end text-[13px] font-medium text-accent underline-offset-2 hover:underline">
        {t8('forgot')}
      </Link>
      {alerts}
      <Button type="submit" size="lg" loading={loading} disabled={!email || !password} className="mt-1 justify-center">
        Sign in
      </Button>
      <div className="flex items-center gap-3 text-xs text-fg-subtle" aria-hidden>
        <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
      </div>
      <Button type="button" variant="outline" size="lg" className="justify-center" onClick={() => switchMode('sso')}>
        <KeyRound className="h-4 w-4" /> Continue with SSO
      </Button>
      <p className="text-center text-[13px] text-fg-muted">
        New to Edura?{' '}
        <Link href="/signup" className="font-medium text-accent underline-offset-2 hover:underline">Create a workspace</Link>
      </p>
    </form>
  );
}

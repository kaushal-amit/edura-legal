'use client';
// Phase 8 — S: set a new password from an emailed reset link (/reset-password?token=…).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { passwordProblem } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Field, Input } from '@/components/ui';
import { NewPasswordField } from '@/components/security-p8/MfaParts';

export default function ResetPasswordPage() {
  const t = useTranslations('securityP8.reset');
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get('token'));
    // Keep the token out of the address bar (and so out of history and referrers) once read.
    window.history.replaceState(null, '', '/reset-password');
  }, []);

  const mismatch = confirm.length > 0 && confirm !== password;
  const valid = !!token && !!password && !passwordProblem(password) && confirm === password;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setError(null);
    setLoading(true);
    try {
      await api.post('/auth/password/reset', { token, password });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-[28px]">{t('doneTitle')}</h1>
        <p className="text-sm text-fg-muted">{t('done')}</p>
        <Link href="/login" className="font-medium text-accent underline-offset-2 hover:underline">{t('signIn')}</Link>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-2">
        <h1 className="font-display text-[28px]">{t('title')}</h1>
        <p className="mt-1.5 text-sm text-fg-muted">{t('body')}</p>
      </div>
      {token === undefined ? null : !token ? (
        <p role="alert" className="rounded-md bg-negative-soft px-3 py-2 text-[13px] text-negative">{t('missingToken')}</p>
      ) : (
        <>
          <NewPasswordField id="password" label={t('password')} value={password} onChange={setPassword} />
          <Field label={t('confirm')} htmlFor="confirm" hint={mismatch ? <span className="text-negative">{t('mismatch')}</span> : undefined}>
            <Input id="confirm" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch} />
          </Field>
          {error && <p role="alert" className="rounded-md bg-negative-soft px-3 py-2 text-[13px] text-negative">{error}</p>}
          <Button type="submit" size="lg" loading={loading} disabled={!valid} className="justify-center">{t('submit')}</Button>
        </>
      )}
      <Link href="/forgot-password" className="self-center text-[13px] font-medium text-accent underline-offset-2 hover:underline">{t('newLink')}</Link>
    </form>
  );
}

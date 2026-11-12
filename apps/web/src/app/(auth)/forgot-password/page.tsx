'use client';
// Phase 8 — S: request a password reset link (the answer never says whether the email has an account).
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Field, Input } from '@/components/ui';

export default function ForgotPasswordPage() {
  const t = useTranslations('securityP8.forgot');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await api.post('/auth/password/forgot', { email: email.trim() });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-2">
        <h1 className="font-display text-[28px]">{t('title')}</h1>
        <p className="mt-1.5 text-sm text-fg-muted">{t('body')}</p>
      </div>
      {sent ? (
        <p role="status" className="rounded-md bg-accent-soft px-3 py-2 text-[13px] text-fg">{t('sent')}</p>
      ) : (
        <>
          <Field label={t('email')} htmlFor="email">
            <Input id="email" type="email" autoComplete="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          {error && <p role="alert" className="rounded-md bg-negative-soft px-3 py-2 text-[13px] text-negative">{error}</p>}
          <Button type="submit" size="lg" loading={loading} disabled={!valid} className="justify-center">{t('submit')}</Button>
        </>
      )}
      <Link href="/login" className="self-center text-[13px] font-medium text-accent underline-offset-2 hover:underline">{t('back')}</Link>
    </form>
  );
}

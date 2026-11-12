'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { passwordProblem, type MeDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Field, Input } from '@/components/ui';
import { NewPasswordField } from '@/components/security-p8/MfaParts';

export default function SignupPage() {
  const qc = useQueryClient();
  const t = useTranslations('securityP8.password');
  const [form, setForm] = useState({ name: '', workspaceName: '', email: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  // Phase 8 — S: the same password policy as the API (length, breached list, no email or name).
  const weak = passwordProblem(form.password, { email: form.email.trim(), name: form.name.trim() });
  const valid = form.name.trim() && form.workspaceName.trim() && form.email.trim() && form.password && !weak;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid) return;
    setError(null);
    setLoading(true);
    try {
      const me = await api.post<MeDTO>('/auth/signup', {
        name: form.name.trim(), workspaceName: form.workspaceName.trim(), email: form.email.trim(), password: form.password,
      });
      qc.setQueryData(['me'], me);
      window.location.assign('/');
    } catch (err) {
      setError(errorMessage(err));
      setLoading(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-2">
        <h1 className="font-display text-[28px]">Create your workspace</h1>
        <p className="mt-1.5 text-sm text-fg-muted">You will be the owner and can invite colleagues afterwards.</p>
      </div>
      <Field label="Your name" htmlFor="name">
        <Input id="name" autoComplete="name" autoFocus required maxLength={120} value={form.name} onChange={set('name')} />
      </Field>
      <Field label="Workspace name" htmlFor="workspace" hint="Usually your firm or team. Ignored if you were invited to an existing workspace.">
        <Input id="workspace" autoComplete="organization" required maxLength={120} value={form.workspaceName} onChange={set('workspaceName')} />
      </Field>
      <Field label="Work email" htmlFor="email">
        <Input id="email" type="email" autoComplete="email" required value={form.email} onChange={set('email')} />
      </Field>
      <NewPasswordField id="password" label={t('label')} value={form.password} onChange={(v) => setForm((f) => ({ ...f, password: v }))} email={form.email.trim()} name={form.name.trim()} />
      {error && <p role="alert" className="rounded-md bg-negative-soft px-3 py-2 text-[13px] text-negative">{error}</p>}
      <Button type="submit" size="lg" loading={loading} disabled={!valid} className="mt-1 justify-center">
        Create workspace
      </Button>
      <p className="text-center text-[13px] text-fg-muted">
        Already have an account?{' '}
        <Link href="/login" className="font-medium text-accent underline-offset-2 hover:underline">Sign in</Link>
      </p>
    </form>
  );
}

'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import type { MeDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Field, Input } from '@/components/ui';

/** Only same-origin paths are accepted as a post-login destination. */
function safeNext(): string {
  const next = new URLSearchParams(window.location.search).get('next');
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

export default function LoginPage() {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const me = await api.post<MeDTO>('/auth/login', { email: email.trim(), password });
      qc.setQueryData(['me'], me);
      window.location.assign(safeNext());
    } catch (err) {
      setError(errorMessage(err));
      setLoading(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-2">
        <h1 className="font-display text-[28px]">Sign in</h1>
        <p className="mt-1.5 text-sm text-fg-muted">Welcome back. Enter your details to continue.</p>
      </div>
      <Field label="Work email" htmlFor="email">
        <Input id="email" type="email" autoComplete="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      {error && <p role="alert" className="rounded-md bg-negative-soft px-3 py-2 text-[13px] text-negative">{error}</p>}
      <Button type="submit" size="lg" loading={loading} disabled={!email || !password} className="mt-1 justify-center">
        Sign in
      </Button>
      <p className="text-center text-[13px] text-fg-muted">
        New to Edura?{' '}
        <Link href="/signup" className="font-medium text-accent underline-offset-2 hover:underline">Create a workspace</Link>
      </p>
    </form>
  );
}

'use client';
// Phase 11 — S1 (F1): "verify your email" notice under the top bar while a password signup has not confirmed its
// address. Pending invitations for the address are accepted only after the link in that email is opened.
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Button, Notice } from '@/components/ui';

export function VerifyEmailBanner() {
  const t = useTranslations('verifyEmail.banner');
  const me = useMe();
  const [sent, setSent] = useState(false);
  const resend = useMutation({
    mutationFn: () => api.post<{ sent: boolean; expiresAt: string | null }>('/auth/verify-email/resend'),
    onSuccess: () => setSent(true),
  });
  if (!me.data || me.data.emailVerified !== false) return null;
  const email = me.data.user.email;
  return (
    <div className="shrink-0 px-3 pt-3 md:px-6">
      <Notice
        tone="warning"
        title={t('title')}
        className="mx-auto max-w-5xl py-2"
        action={sent ? undefined : (
          <Button variant="secondary" size="sm" disabled={resend.isPending} onClick={() => resend.mutate()}>
            {resend.isPending ? t('sending') : t('resend')}
          </Button>
        )}
      >
        <span className="break-words">
          {sent ? t('sent', { email }) : t('body', { email })}
          {resend.isError && <span role="alert" className="mt-1 block text-negative">{errorMessage(resend.error)}</span>}
        </span>
      </Notice>
    </div>
  );
}

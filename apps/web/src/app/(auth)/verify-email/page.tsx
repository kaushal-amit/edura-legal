'use client';
// Phase 11 — S1 (F1): confirms the email address from the emailed link (/verify-email?token=…). Pending invitations
// for the address are accepted here; when the same person is signed in, the session moves to the workspace joined.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Notice } from '@/components/ui';

interface VerifyResult {
  verified: true;
  joined: { workspaceId: string; name: string; role: string }[];
  switched: boolean;
  signInRequired: boolean;
}

type State = { kind: 'loading' } | { kind: 'missing' } | { kind: 'error'; message: string } | { kind: 'done'; result: VerifyResult };

export default function VerifyEmailPage() {
  const t = useTranslations('verifyEmail.page');
  const qc = useQueryClient();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const token = new URLSearchParams(window.location.search).get('token');
    // Keep the token out of the address bar (and so out of history and referrers) once read.
    window.history.replaceState(null, '', '/verify-email');
    if (!token) { setState({ kind: 'missing' }); return; }
    api.post<VerifyResult>('/auth/verify-email', { token })
      .then((result) => {
        setState({ kind: 'done', result });
        void qc.invalidateQueries();
      })
      .catch((err: unknown) => setState({ kind: 'error', message: errorMessage(err) }));
  }, [qc]);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-display text-3xl">{state.kind === 'done' ? t('doneTitle') : t('title')}</h1>
      {state.kind === 'loading' && <p className="text-sm text-fg-muted" role="status">{t('working')}</p>}
      {state.kind === 'missing' && <Notice tone="critical">{t('missingToken')}</Notice>}
      {state.kind === 'error' && (
        <Notice tone="critical" title={t('failedTitle')}>
          <span className="block">{state.message}</span>
          <span className="mt-1 block">{t('resendHint')}</span>
        </Notice>
      )}
      {state.kind === 'done' && (
        <>
          <p className="text-sm text-fg-muted">{t('done')}</p>
          {state.result.joined.length > 0 && (
            <p className="text-sm text-fg">{t('joined', { names: state.result.joined.map((j) => j.name).join(', ') })}</p>
          )}
          {state.result.switched && state.result.joined[0] && (
            <p className="text-sm text-fg-muted">{t('switched', { name: state.result.joined[0].name })}</p>
          )}
          {state.result.signInRequired && state.result.joined[0] && (
            <Notice tone="info">{t('signInRequired', { name: state.result.joined[0].name })}</Notice>
          )}
        </>
      )}
      <div className="flex gap-4">
        {state.kind === 'done' && !state.result.signInRequired && (
          <Link href="/" className="font-medium text-accent underline-offset-2 hover:underline">{t('continue')}</Link>
        )}
        {state.kind !== 'loading' && (
          <Link href="/login" className="font-medium text-accent underline-offset-2 hover:underline">{t('signIn')}</Link>
        )}
      </div>
    </div>
  );
}

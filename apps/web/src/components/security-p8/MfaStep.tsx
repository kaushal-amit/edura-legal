'use client';
// Phase 8 — S: the second sign-in step. 'verify': enter a code from the authenticator app (or a recovery code).
// 'enrol': the workspace requires MFA and none is set up yet, so the person sets it up here before any session exists.
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ShieldCheck } from 'lucide-react';
import type { LoginMfaChallengeDTO, MeDTO, MfaEnrolConfirmDTO, MfaEnrolStartDTO } from '@edura/shared';
import { ApiError, api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Button, Field, Skeleton } from '@/components/ui';
import { CodeInput, EnrolSecret, RecoveryCodes } from './MfaParts';

export function MfaStep({ challenge, onDone, onRestart }: {
  challenge: LoginMfaChallengeDTO; onDone: (me: MeDTO) => void; onRestart: (message?: string) => void;
}) {
  const t = useTranslations('securityP8.login');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [enrol, setEnrol] = useState<MfaEnrolStartDTO | null>(null);
  const [done, setDone] = useState<{ codes: string[]; me: MeDTO } | null>(null);
  const restart = useRef(onRestart);
  restart.current = onRestart;
  const enrolStarted = useRef<string | null>(null);

  // The challenge expires after a few minutes; send the person back to the password step then.
  useEffect(() => {
    const ms = Date.parse(challenge.expiresAt) - Date.now();
    const timer = setTimeout(() => restart.current(t('expired')), Math.max(0, ms));
    return () => clearTimeout(timer);
  }, [challenge.expiresAt, t]);

  useEffect(() => {
    if (challenge.mode !== 'enrol' || enrolStarted.current === challenge.challenge) return;
    enrolStarted.current = challenge.challenge; // once per challenge (a second start would replace the secret)
    api.post<MfaEnrolStartDTO>('/auth/mfa/challenge/enrol', { challenge: challenge.challenge })
      .then(setEnrol)
      .catch((e) => restart.current(errorMessage(e)));
  }, [challenge]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (challenge.mode === 'verify') {
        onDone(await api.post<MeDTO>('/auth/mfa/challenge/verify', { challenge: challenge.challenge, code: code.trim() }));
        return;
      }
      const r = await api.post<MfaEnrolConfirmDTO>('/auth/mfa/challenge/enrol/confirm', { challenge: challenge.challenge, code: code.trim() });
      setDone({ codes: r.recoveryCodes, me: r.me! });
    } catch (err) {
      // A burnt or expired challenge cannot be retried: start again from the password.
      if (err instanceof ApiError && err.status === 401 && /expired|Sign in again/i.test(err.message)) onRestart(err.message);
      else setError(errorMessage(err));
      setCode('');
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4">
        <div className="mb-1">
          <h1 className="font-display text-[28px]">{t('recoveryTitle')}</h1>
          <p className="mt-1.5 text-sm text-fg-muted">{t('recoveryIntro')}</p>
        </div>
        <RecoveryCodes codes={done.codes} />
        <Button size="lg" className="justify-center" onClick={() => onDone(done.me)}>{t('continue')}</Button>
      </div>
    );
  }

  const enrolling = challenge.mode === 'enrol';
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <div className="mb-1">
        <h1 className="flex items-center gap-2 font-display text-[28px]"><ShieldCheck className="h-6 w-6 text-accent" /> {enrolling ? t('enrolTitle') : t('mfaTitle')}</h1>
        <p className="mt-1.5 text-sm text-fg-muted">{enrolling ? t('enrolBody') : t('mfaBody')}</p>
      </div>
      {enrolling && (enrol ? <EnrolSecret enrol={enrol} /> : <Skeleton className="h-44 w-full" />)}
      <Field label={enrolling ? t('enrolCode') : t('mfaCode')} htmlFor="mfa-code" hint={enrolling ? undefined : t('recoveryHint')}>
        <CodeInput id="mfa-code" value={code} onChange={setCode} allowRecovery={!enrolling} autoFocus />
      </Field>
      {error && <p role="alert" className="rounded-md bg-negative-soft px-3 py-2 text-[13px] text-negative">{error}</p>}
      <Button type="submit" size="lg" loading={loading} disabled={code.trim().length < 6 || (enrolling && !enrol)} className="justify-center">
        {enrolling ? t('enrolConfirm') : t('verify')}
      </Button>
      <button type="button" onClick={() => onRestart()} className="self-center rounded text-[13px] font-medium text-accent underline-offset-2 hover:underline">
        {t('back')}
      </button>
    </form>
  );
}

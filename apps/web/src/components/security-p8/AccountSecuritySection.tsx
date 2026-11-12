'use client';
// Phase 8 — S: Settings → Sign-in security (personal): two-factor authentication and password change.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ShieldCheck, ShieldOff } from 'lucide-react';
import { passwordProblem, type MfaEnrolStartDTO, type MfaRecoveryCodesDTO, type MfaStatusDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Card, Field, Input, Skeleton } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';
import { CodeInput, EnrolSecret, NewPasswordField, RecoveryCodes } from './MfaParts';

const KEY = ['auth', 'mfa'] as const;

function TwoFactorCard() {
  const t = useTranslations('securityP8.mfa');
  const qc = useQueryClient();
  const status = useQuery({ queryKey: KEY, queryFn: () => api.get<MfaStatusDTO>('/auth/mfa') });
  const [enrol, setEnrol] = useState<MfaEnrolStartDTO | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [mode, setMode] = useState<'idle' | 'regenerate' | 'disable'>('idle');
  const [password, setPassword] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });

  const start = useMutation({ mutationFn: () => api.post<MfaEnrolStartDTO>('/auth/mfa/enrol'), onSuccess: (r) => { setEnrol(r); setCodes(null); setCode(''); }, onError: (e) => toast.error(errorMessage(e)) });
  const confirm = useMutation({
    mutationFn: () => api.post<MfaRecoveryCodesDTO>('/auth/mfa/enrol/confirm', { code }),
    onSuccess: (r) => { setCodes(r.recoveryCodes); setEnrol(null); setCode(''); toast.success(t('enabledToast')); void refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const regenerate = useMutation({
    mutationFn: () => api.post<MfaRecoveryCodesDTO>('/auth/mfa/recovery-codes', { code }),
    onSuccess: (r) => { setCodes(r.recoveryCodes); setMode('idle'); setCode(''); void refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const disable = useMutation({
    mutationFn: () => api.post('/auth/mfa/disable', { code, password }),
    onSuccess: () => { setMode('idle'); setCode(''); setPassword(''); setCodes(null); toast.success(t('disabledToast')); void refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (status.isLoading) return <Skeleton className="h-32 w-full" />;
  const s = status.data;
  if (!s) return null;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {s.enabled ? <ShieldCheck className="mt-0.5 h-5 w-5 text-positive" /> : <ShieldOff className="mt-0.5 h-5 w-5 text-fg-subtle" />}
          <div>
            <div className="flex items-center gap-2 text-sm font-medium">
              {t('title')}
              <Badge tone={s.enabled ? 'positive' : 'neutral'}>{s.enabled ? t('statusOn') : t('statusOff')}</Badge>
              {s.required && <Badge tone="caution">{t('required')}</Badge>}
            </div>
            <p className="mt-1 max-w-xl text-[13px] text-fg-muted">{s.exempt ? t('exempt') : t('description')}</p>
            {s.enabled && <p className="mt-1 text-xs text-fg-subtle">{t('recoveryRemaining', { count: s.recoveryCodesRemaining })}</p>}
          </div>
        </div>
        {!s.exempt && !s.enabled && !enrol && <Button size="sm" loading={start.isPending} onClick={() => start.mutate()}>{t('setUp')}</Button>}
        {s.enabled && mode === 'idle' && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => { setMode('regenerate'); setCode(''); }}>{t('regenerate')}</Button>
            {!s.required && <Button size="sm" variant="ghost" onClick={() => { setMode('disable'); setCode(''); }}>{t('turnOff')}</Button>}
          </div>
        )}
      </div>

      {enrol && (
        <form className="mt-5 space-y-4 border-t border-border pt-5" onSubmit={(e) => { e.preventDefault(); confirm.mutate(); }}>
          <EnrolSecret enrol={enrol} />
          <Field label={t('confirmCode')} htmlFor="mfa-enrol-code">
            <div className="flex gap-2">
              <CodeInput id="mfa-enrol-code" value={code} onChange={setCode} autoFocus />
              <Button type="submit" loading={confirm.isPending} disabled={code.length !== 6}>{t('confirm')}</Button>
              <Button type="button" variant="ghost" onClick={() => setEnrol(null)}>{t('cancel')}</Button>
            </div>
          </Field>
        </form>
      )}

      {mode !== 'idle' && (
        <form className="mt-5 space-y-3 border-t border-border pt-5" onSubmit={(e) => { e.preventDefault(); if (mode === 'regenerate') regenerate.mutate(); else disable.mutate(); }}>
          <Field label={t('codePrompt')} htmlFor="mfa-code" hint={t('recoveryAccepted')}>
            <CodeInput id="mfa-code" value={code} onChange={setCode} allowRecovery autoFocus />
          </Field>
          {mode === 'disable' && (
            <Field label={t('passwordPrompt')} htmlFor="mfa-password">
              <Input id="mfa-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
          )}
          <div className="flex gap-2">
            <Button type="submit" variant={mode === 'disable' ? 'danger' : 'primary'} loading={regenerate.isPending || disable.isPending} disabled={code.trim().length < 6 || (mode === 'disable' && !password)}>
              {mode === 'disable' ? t('turnOff') : t('regenerate')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setMode('idle')}>{t('cancel')}</Button>
          </div>
        </form>
      )}

      {codes && <div className="mt-5"><RecoveryCodes codes={codes} /></div>}
    </Card>
  );
}

function ChangePasswordCard() {
  const t = useTranslations('securityP8.changePassword');
  const me = useMe();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const save = useMutation({
    mutationFn: () => api.post('/auth/password', { currentPassword: current, newPassword: next }),
    onSuccess: () => { setCurrent(''); setNext(''); toast.success(t('done')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const weak = passwordProblem(next, { email: me.data?.user.email, name: me.data?.user.name });
  return (
    <Card className="p-5">
      <div className="text-sm font-medium">{t('title')}</div>
      <p className="mt-1 text-[13px] text-fg-muted">{t('description')}</p>
      <form className="mt-4 grid max-w-md gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label={t('current')} htmlFor="pw-current">
          <Input id="pw-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <NewPasswordField id="pw-new" label={t('next')} value={next} onChange={setNext} email={me.data?.user.email} name={me.data?.user.name} />
        <div><Button type="submit" loading={save.isPending} disabled={!current || !next || !!weak}>{t('submit')}</Button></div>
      </form>
    </Card>
  );
}

/** Settings tab: personal sign-in security. SSO-only accounts see the exemption note and no password form. */
export function AccountSecuritySection() {
  const t = useTranslations('securityP8');
  const status = useQuery({ queryKey: KEY, queryFn: () => api.get<MfaStatusDTO>('/auth/mfa') });
  return (
    <div className="flex flex-col gap-6">
      <SectionHeading title={t('account.title')} description={t('account.description')} />
      <TwoFactorCard />
      {status.data && !status.data.exempt && <ChangePasswordCard />}
    </div>
  );
}

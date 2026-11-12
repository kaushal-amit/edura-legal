'use client';
// Phase 8 — S: Settings → Sign-in security (personal): two-factor authentication and password change.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { z } from 'zod';
import { ShieldCheck, ShieldOff } from 'lucide-react';
import { passwordProblem, type MfaEnrolStartDTO, type MfaRecoveryCodesDTO, type MfaStatusDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Card, CardHeader, Input, SettingsSection, Skeleton, StatusDot } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { CodeInput, EnrolSecret, NewPasswordField, RecoveryCodes } from './MfaParts';

const KEY = ['auth', 'mfa'] as const;

const enrolSchema = z.object({ code: z.string().trim().length(6, { message: 'validation.minChars' }) });
const manageSchema = z.object({ code: z.string().trim().min(6), password: z.string() });

/** Confirm a pending enrolment with the 6-digit code. */
function EnrolConfirmForm({ enrol, onDone, onCancel }: { enrol: MfaEnrolStartDTO; onDone: (codes: string[]) => void; onCancel: () => void }) {
  const t = useTranslations('securityP8.mfa');
  const form = useZodForm(enrolSchema, { defaultValues: { code: '' } });
  const confirm = useMutation({
    mutationFn: (v: z.output<typeof enrolSchema>) => api.post<MfaRecoveryCodesDTO>('/auth/mfa/enrol/confirm', v),
    onSuccess: (r) => onDone(r.recoveryCodes),
    onError: (e) => { form.setError('root', { message: errorMessage(e) }); form.resetField('code'); },
  });
  return (
    <Form form={form} className="mt-5 space-y-4 border-t border-border pt-5" onSubmit={(v) => confirm.mutateAsync(v).catch(() => undefined)}>
      <EnrolSecret enrol={enrol} />
      <FormField form={form} name="code" label={t('confirmCode')} required
        render={({ value, setValue, invalid, id }) => <CodeInput id={id} value={value} onChange={setValue} autoFocus invalid={invalid} />} />
      <FormRootError form={form} />
      <div className="flex gap-2">
        <SubmitButton form={form}>{t('confirm')}</SubmitButton>
        <Button type="button" variant="ghost" onClick={onCancel}>{t('cancel')}</Button>
      </div>
    </Form>
  );
}

/** Regenerate recovery codes, or turn two-step verification off: both need a current code (and, to turn off, the password). */
function ManageForm({ mode, onDone, onCancel }: { mode: 'regenerate' | 'disable'; onDone: (codes: string[] | null) => void; onCancel: () => void }) {
  const t = useTranslations('securityP8.mfa');
  const schema = manageSchema.superRefine((v, ctx) => {
    if (mode === 'disable' && !v.password) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: 'validation.required' });
  });
  const form = useZodForm(schema, { defaultValues: { code: '', password: '' } });
  const run = useMutation({
    mutationFn: (v: z.output<typeof schema>) => (mode === 'regenerate'
      ? api.post<MfaRecoveryCodesDTO>('/auth/mfa/recovery-codes', { code: v.code })
      : api.post('/auth/mfa/disable', { code: v.code, password: v.password })),
    onSuccess: (r) => onDone(mode === 'regenerate' ? (r as MfaRecoveryCodesDTO).recoveryCodes : null),
    onError: (e) => { form.setError('root', { message: errorMessage(e) }); form.resetField('code'); },
  });
  return (
    <Form form={form} className="mt-5 space-y-3 border-t border-border pt-5" onSubmit={(v) => run.mutateAsync(v).catch(() => undefined)}>
      <FormField form={form} name="code" label={t('codePrompt')} hint={t('recoveryAccepted')} required
        render={({ value, setValue, invalid, id }) => <CodeInput id={id} value={value} onChange={setValue} allowRecovery autoFocus invalid={invalid} />} />
      {mode === 'disable' && (
        <FormField form={form} name="password" label={t('passwordPrompt')} required>
          {(f) => <Input type="password" autoComplete="current-password" {...f} />}
        </FormField>
      )}
      <FormRootError form={form} />
      <div className="flex gap-2">
        <SubmitButton form={form} variant={mode === 'disable' ? 'danger' : 'primary'}>{mode === 'disable' ? t('turnOff') : t('regenerate')}</SubmitButton>
        <Button type="button" variant="ghost" onClick={onCancel}>{t('cancel')}</Button>
      </div>
    </Form>
  );
}

function TwoFactorCard() {
  const t = useTranslations('securityP8.mfa');
  const qc = useQueryClient();
  const status = useQuery({ queryKey: KEY, queryFn: () => api.get<MfaStatusDTO>('/auth/mfa') });
  const [enrol, setEnrol] = useState<MfaEnrolStartDTO | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [mode, setMode] = useState<'idle' | 'regenerate' | 'disable'>('idle');
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });

  const start = useMutation({ mutationFn: () => api.post<MfaEnrolStartDTO>('/auth/mfa/enrol'), onSuccess: (r) => { setEnrol(r); setCodes(null); }, onError: (e) => toast.error(errorMessage(e)) });

  if (status.isLoading) return <Skeleton className="h-32 w-full" />;
  const s = status.data;
  if (!s) return null;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          {s.enabled ? <ShieldCheck className="mt-0.5 h-5 w-5 text-positive" /> : <ShieldOff className="mt-0.5 h-5 w-5 text-fg-subtle" />}
          <div>
            <div className="flex items-center gap-2 text-ui font-medium">
              {t('title')}
              <StatusDot tone={s.enabled ? 'positive' : 'neutral'} label={s.enabled ? t('statusOn') : t('statusOff')} />
              {s.required && <Badge variant="dot" tone="caution">{t('required')}</Badge>}
            </div>
            <p className="mt-1 max-w-xl text-ui text-fg-muted">{s.exempt ? t('exempt') : t('description')}</p>
            {s.enabled && <p className="mt-1 text-xs text-fg-subtle">{t('recoveryRemaining', { count: s.recoveryCodesRemaining })}</p>}
          </div>
        </div>
        {!s.exempt && !s.enabled && !enrol && <Button size="sm" loading={start.isPending} onClick={() => start.mutate()}>{t('setUp')}</Button>}
        {s.enabled && mode === 'idle' && (
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setMode('regenerate')}>{t('regenerate')}</Button>
            {!s.required && <Button size="sm" variant="ghost" onClick={() => setMode('disable')}>{t('turnOff')}</Button>}
          </div>
        )}
      </div>

      {enrol && (
        <EnrolConfirmForm
          enrol={enrol} onCancel={() => setEnrol(null)}
          onDone={(c) => { setCodes(c); setEnrol(null); toast.success(t('enabledToast')); void refresh(); }}
        />
      )}

      {mode !== 'idle' && (
        <ManageForm
          key={mode} mode={mode} onCancel={() => setMode('idle')}
          onDone={(c) => {
            setMode('idle');
            setCodes(c);
            if (mode === 'disable') toast.success(t('disabledToast'));
            void refresh();
          }}
        />
      )}

      {codes && <div className="mt-5"><RecoveryCodes codes={codes} /></div>}
    </Card>
  );
}

function ChangePasswordCard() {
  const t = useTranslations('securityP8.changePassword');
  const me = useMe();
  const schema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(1) }).superRefine((v, ctx) => {
    if (v.newPassword && passwordProblem(v.newPassword, { email: me.data?.user.email, name: me.data?.user.name })) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['newPassword'], message: 'validation.passwordPolicy' });
    }
  });
  const form = useZodForm(schema, { defaultValues: { currentPassword: '', newPassword: '' } });
  const save = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.post('/auth/password', v),
    onSuccess: () => { form.reset(); toast.success(t('done')); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Card>
      <CardHeader title={t('title')} description={t('description')} />
      <Form form={form} className="grid max-w-md gap-3 p-4" onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)}>
        <FormField form={form} name="currentPassword" label={t('current')} required>
          {(f) => <Input type="password" autoComplete="current-password" {...f} />}
        </FormField>
        <NewPasswordField
          id="pw-new" label={t('next')} value={form.watch('newPassword')} email={me.data?.user.email} name={me.data?.user.name}
          onChange={(v) => form.setValue('newPassword', v, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })}
        />
        {form.formState.errors.newPassword && !form.watch('newPassword') && (
          <p role="alert" className="-mt-2 text-xs text-negative">{form.formState.errors.newPassword.message}</p>
        )}
        <FormRootError form={form} />
        <div><SubmitButton form={form}>{t('submit')}</SubmitButton></div>
      </Form>
    </Card>
  );
}

/** Settings tab: personal sign-in security. SSO-only accounts see the exemption note and no password form. */
export function AccountSecuritySection() {
  const t = useTranslations('securityP8');
  const status = useQuery({ queryKey: KEY, queryFn: () => api.get<MfaStatusDTO>('/auth/mfa') });
  return (
    <SettingsSection title={t('account.title')} description={t('account.description')}>
      <TwoFactorCard />
      {status.data && !status.data.exempt && <ChangePasswordCard />}
    </SettingsSection>
  );
}

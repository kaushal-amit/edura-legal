'use client';
// Phase 8 — S: set a new password from an emailed reset link (/reset-password?token=…).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { passwordProblem } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { z } from 'zod';
import { Input, Notice } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { NewPasswordField } from '@/components/security-p8/MfaParts';

const schema = z.object({ password: z.string().min(1), confirm: z.string().min(1) })
  .superRefine((v, ctx) => {
    if (v.password && passwordProblem(v.password)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: 'validation.passwordPolicy' });
    if (v.confirm && v.confirm !== v.password) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['confirm'], message: 'validation.passwordsMatch' });
  });

export default function ResetPasswordPage() {
  const t = useTranslations('securityP8.reset');
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [done, setDone] = useState(false);
  const form = useZodForm(schema, { defaultValues: { password: '', confirm: '' } });

  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get('token'));
    // Keep the token out of the address bar (and so out of history and referrers) once read.
    window.history.replaceState(null, '', '/reset-password');
  }, []);

  async function submit(v: z.output<typeof schema>) {
    try {
      await api.post('/auth/password/reset', { token, password: v.password });
      setDone(true);
    } catch (err) {
      form.setError('root', { message: errorMessage(err) });
    }
  }

  if (done) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-3xl">{t('doneTitle')}</h1>
        <p className="text-sm text-fg-muted">{t('done')}</p>
        <Link href="/login" className="font-medium text-accent underline-offset-2 hover:underline">{t('signIn')}</Link>
      </div>
    );
  }

  return (
    <Form form={form} onSubmit={submit} className="flex flex-col gap-4">
      <div className="mb-2">
        <h1 className="font-display text-3xl">{t('title')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t('body')}</p>
      </div>
      {token === undefined ? null : !token ? (
        <Notice tone="critical">{t('missingToken')}</Notice>
      ) : (
        <>
          <NewPasswordField
            id="password" label={t('password')} value={form.watch('password')}
            onChange={(v) => form.setValue('password', v, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })}
          />
          {form.formState.errors.password && !form.watch('password') && (
            <p role="alert" className="-mt-2 text-xs text-negative">{form.formState.errors.password.message}</p>
          )}
          <FormField form={form} name="confirm" label={t('confirm')} required>
            {(f) => <Input type="password" autoComplete="new-password" {...f} />}
          </FormField>
          <FormRootError form={form} />
          <SubmitButton form={form} size="lg" className="justify-center">{t('submit')}</SubmitButton>
        </>
      )}
      <Link href="/forgot-password" className="self-center text-ui font-medium text-accent underline-offset-2 hover:underline">{t('newLink')}</Link>
    </Form>
  );
}

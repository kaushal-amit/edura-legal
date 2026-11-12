'use client';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { passwordProblem, type MeDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Input } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { NewPasswordField } from '@/components/security-p8/MfaParts';

// Same rules as the API (SignupSchema) plus the shared password policy (length, breached list, no email or name).
const schema = z.object({
  name: z.string().trim().min(1).max(120),
  workspaceName: z.string().trim().min(1).max(120),
  email: z.string().trim().min(1).email(),
  password: z.string().min(1),
}).superRefine((v, ctx) => {
  if (v.password && passwordProblem(v.password, { email: v.email, name: v.name })) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: 'validation.passwordPolicy' });
  }
});

export default function SignupPage() {
  const qc = useQueryClient();
  const t = useTranslations('auth.signup');
  const tp = useTranslations('securityP8.password');
  const form = useZodForm(schema, { defaultValues: { name: '', workspaceName: '', email: '', password: '' } });
  const [email, name] = form.watch(['email', 'name']);

  async function submit(v: z.output<typeof schema>) {
    try {
      const me = await api.post<MeDTO | { mfaRequired: true }>('/auth/signup', v);
      // Phase 11 — S1: a workspace that requires a second factor answers with a challenge; sign in to enrol.
      if ('mfaRequired' in me) { window.location.assign('/login'); return; }
      qc.setQueryData(['me'], me);
      window.location.assign('/');
    } catch (err) {
      form.setError('root', { message: errorMessage(err) });
    }
  }

  return (
    <Form form={form} onSubmit={submit} className="flex flex-col gap-4">
      <div className="mb-2">
        <h1 className="font-display text-3xl">{t('title')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t('subtitle')}</p>
      </div>
      <FormField form={form} name="name" label={t('name')} required>
        {(f) => <Input autoComplete="name" autoFocus maxLength={120} {...f} />}
      </FormField>
      <FormField form={form} name="workspaceName" label={t('workspace')} hint={t('workspaceHint')} required>
        {(f) => <Input autoComplete="organization" maxLength={120} {...f} />}
      </FormField>
      <FormField form={form} name="email" label={t('email')} required>
        {(f) => <Input type="email" autoComplete="email" inputMode="email" {...f} />}
      </FormField>
      {/* The password field shows the policy and strength itself; the schema enforces the same rules on submit. */}
      <NewPasswordField
        id="password" label={tp('label')} value={form.watch('password')} email={email.trim()} name={name.trim()}
        onChange={(v) => form.setValue('password', v, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })}
      />
      {form.formState.errors.password && !form.watch('password') && (
        <p role="alert" className="-mt-2 text-xs text-negative">{form.formState.errors.password.message}</p>
      )}
      <FormRootError form={form} />
      <SubmitButton form={form} size="lg" className="mt-1 justify-center">{t('submit')}</SubmitButton>
      <p className="text-center text-ui text-fg-muted">
        {t('haveAccount')}{' '}
        <Link href="/login" className="font-medium text-accent underline-offset-2 hover:underline">{t('signIn')}</Link>
      </p>
    </Form>
  );
}

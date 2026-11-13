'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { passwordProblem, type InviteLinkPreviewDTO, type MeDTO, type SignupPendingInviteDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Input, Notice } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { NewPasswordField } from '@/components/security-p8/MfaParts';

// Same rules as the API (SignupSchema) plus the shared password policy (length, breached list, no email or name).
const schema = z.object({
  name: z.string().trim().min(1).max(120),
  // Phase 13 — A1: not asked when the person comes through an invite link (invited people get no workspace).
  workspaceName: z.string().trim().max(120),
  email: z.string().trim().min(1).email(),
  password: z.string().min(1),
  invited: z.boolean(),
}).superRefine((v, ctx) => {
  if (!v.invited && !v.workspaceName) ctx.addIssue({ code: z.ZodIssueCode.too_small, minimum: 1, type: 'string', inclusive: true, path: ['workspaceName'] });
  if (v.password && passwordProblem(v.password, { email: v.email, name: v.name })) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['password'], message: 'validation.passwordPolicy' });
  }
});

export default function SignupPage() {
  const qc = useQueryClient();
  const t = useTranslations('auth.signup');
  const tp = useTranslations('securityP8.password');
  const form = useZodForm(schema, { defaultValues: { name: '', workspaceName: '', email: '', password: '', invited: false } });
  // Phase 13 — A1: /signup?invite=<token> (a copied invite link). The token leaves the address bar once read.
  const [invite, setInvite] = useState<{ token: string; preview: InviteLinkPreviewDTO } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('invite');
    if (!token) return;
    window.history.replaceState(null, '', '/signup');
    api.post<InviteLinkPreviewDTO>('/invite-links/preview', { token })
      .then((preview) => { setInvite({ token, preview }); if (preview.valid) form.setValue('invited', true); })
      .catch(() => setInvite({ token, preview: { valid: false, workspaceName: null, role: null } }));
  }, [form]);
  const linkOk = !!invite?.preview.valid;
  const [email, name] = form.watch(['email', 'name']);

  async function submit(v: z.output<typeof schema>) {
    try {
      const { invited: _invited, ...fields } = v;
      const me = await api.post<MeDTO | { mfaRequired: true } | SignupPendingInviteDTO>('/auth/signup', {
        ...fields, workspaceName: fields.workspaceName || undefined, ...(linkOk && invite ? { inviteToken: invite.token } : {}),
      });
      // Invited: no workspace of their own; they join when they open the verification link we emailed.
      if ('joinPending' in me) { setPending(v.email.trim()); return; }
      // Phase 11 — S1: a workspace that requires a second factor answers with a challenge; sign in to enrol.
      if ('mfaRequired' in me) { window.location.assign('/login'); return; }
      qc.setQueryData(['me'], me);
      window.location.assign('/');
    } catch (err) {
      form.setError('root', { message: errorMessage(err) });
    }
  }

  if (pending) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-display text-3xl">{t('pendingTitle')}</h1>
        <p className="text-sm leading-relaxed text-fg-muted">{t('pendingBody', { email: pending })}</p>
        <Link href="/login" className="font-medium text-accent underline-offset-2 hover:underline">{t('signIn')}</Link>
      </div>
    );
  }

  return (
    <Form form={form} onSubmit={submit} className="flex flex-col gap-4">
      <div className="mb-2">
        <h1 className="font-display text-3xl">{t('title')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t('subtitle')}</p>
      </div>
      {invite && (linkOk
        ? <Notice tone="info">{t('inviteJoin', { workspace: invite.preview.workspaceName ?? '', role: t(`inviteRoles.${invite.preview.role ?? 'member'}`) })}</Notice>
        : <Notice tone="warning">{t('inviteInvalid')}</Notice>)}
      <FormField form={form} name="name" label={t('name')} required>
        {(f) => <Input autoComplete="name" autoFocus maxLength={120} {...f} />}
      </FormField>
      {!linkOk && (
        <FormField form={form} name="workspaceName" label={t('workspace')} hint={t('workspaceHint')} required>
          {(f) => <Input autoComplete="organization" maxLength={120} {...f} />}
        </FormField>
      )}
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

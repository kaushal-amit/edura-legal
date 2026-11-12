'use client';
// Phase 8 — S: request a password reset link (the answer never says whether the email has an account).
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { z } from 'zod';
import { Input, Notice } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';

const schema = z.object({ email: z.string().trim().min(1).email() });

export default function ForgotPasswordPage() {
  const t = useTranslations('securityP8.forgot');
  const [sent, setSent] = useState(false);
  const form = useZodForm(schema, { defaultValues: { email: '' } });

  async function submit(v: z.output<typeof schema>) {
    try {
      await api.post('/auth/password/forgot', v);
      setSent(true);
    } catch (err) {
      form.setError('root', { message: errorMessage(err) });
    }
  }

  return (
    <Form form={form} onSubmit={submit} className="flex flex-col gap-4">
      <div className="mb-2">
        <h1 className="font-display text-3xl">{t('title')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t('body')}</p>
      </div>
      {sent ? (
        <Notice tone="success">{t('sent')}</Notice>
      ) : (
        <>
          <FormField form={form} name="email" label={t('email')} required>
            {(f) => <Input type="email" autoComplete="email" inputMode="email" autoFocus {...f} />}
          </FormField>
          <FormRootError form={form} />
          <SubmitButton form={form} size="lg" className="justify-center">{t('submit')}</SubmitButton>
        </>
      )}
      <Link href="/login" className="self-center text-ui font-medium text-accent underline-offset-2 hover:underline">{t('back')}</Link>
    </Form>
  );
}

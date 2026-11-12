'use client';
// Phase 11 — B5: the first sign-in step of a multi-region deployment. The email is checked against this region and,
// by domain hash only, the other regions; a workspace that lives elsewhere sends the person to that region's sign-in.
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowRight } from 'lucide-react';
import { z } from 'zod';
import type { RegionDirectoryDTO, ResolveRegionDTO } from '@edura/shared';
import { Input, Notice } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';

const schema = z.object({ email: z.string().trim().min(1).email() });

export function RegionEmailStep({ directory, email, onLocal, next }: {
  directory: RegionDirectoryDTO; email: string; onLocal: (email: string) => void; next: string;
}) {
  const t = useTranslations('guardrailsP11.login');
  const tl = useTranslations('auth.login');
  const form = useZodForm(schema, { defaultValues: { email } });
  const [moving, setMoving] = useState<string | null>(null);
  const here = directory.regions.find((r) => r.current);

  async function submit(v: z.output<typeof schema>) {
    let r: ResolveRegionDTO | null = null;
    try {
      r = await api.post<ResolveRegionDTO>('/regions/resolve', { email: v.email });
    } catch {
      r = null; // the lookup is a convenience: sign in here when it fails
    }
    if (r?.redirectUrl) {
      const label = directory.regions.find((x) => x.id === r!.region)?.label ?? r.region ?? '';
      setMoving(label);
      const url = new URL(r.redirectUrl);
      if (next !== '/') url.searchParams.set('next', next);
      window.location.assign(url.toString());
      await new Promise(() => {}); // keep the button busy while the browser navigates
      return;
    }
    onLocal(v.email);
  }

  return (
    <Form form={form} onSubmit={submit} className="flex flex-col gap-4">
      <div className="mb-2">
        <h1 className="font-display text-3xl">{tl('title')}</h1>
        <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t('emailFirst')}</p>
      </div>
      <FormField form={form} name="email" label={tl('email')} required>
        {(f) => <Input type="email" autoComplete="email" inputMode="email" autoFocus className="text-base sm:text-ui" {...f} />}
      </FormField>
      {moving && <Notice tone="info">{t('redirecting', { region: moving })}</Notice>}
      <FormRootError form={form} />
      <SubmitButton form={form} size="lg" className="mt-1 justify-center">{t('continue')}<ArrowRight className="h-4 w-4" aria-hidden /></SubmitButton>
      {here && <p className="text-center text-xs text-fg-subtle">{t('regionNote', { region: here.label })}</p>}
    </Form>
  );
}

'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, Copy, MailCheck, Paperclip, X } from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import { INTAKE_PUBLIC_MAX_FILE_BYTES, INTAKE_PUBLIC_MAX_FILES, type PublicIntakePortalDTO, type PublicIntakeSubmitResultDTO } from '@edura/shared';
import { Button, Card, EmptyState, Input, Select, Skeleton, Textarea, buttonVariants } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { DynamicFields, answersPayload, emptyAnswers, type IntakeAnswerState } from './DynamicFields';
import { AskLegalPortalLink } from '@/components/ask-legal/AskLegalPortalLink'; // Phase 13 — L1

/** Phase 13 — L1: the confirmation also says whether the private link was emailed. */
interface Submission { reference: string; token: string; emailed: boolean; email: string }

/** The public request form for one portal. No session is needed. */
export function PortalForm({ slug }: { slug: string }) {
  const t = useTranslations('intake.portal');
  const portal = useQuery<PublicIntakePortalDTO, ApiError>({
    queryKey: ['intake-public', slug],
    queryFn: () => api.get<PublicIntakePortalDTO>(`/intake/public/${encodeURIComponent(slug)}`),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [submitted, setSubmitted] = useState<Submission | null>(null);

  if (portal.isLoading) {
    return <div className="space-y-3" aria-busy="true"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-64 w-full" /></div>;
  }
  if (portal.isError || !portal.data) {
    return (
      <EmptyState icon={<CircleAlert />} title={t('unavailable')} description={t('unavailableDesc')} />
    );
  }
  const p = portal.data;

  if (submitted) return <Submitted s={submitted} title={p.title} />;

  return (
    <section aria-labelledby="portal-title">
      <h1 id="portal-title" className="font-display text-3xl">{p.title}</h1>
      {p.intro && <p className="mt-2 whitespace-pre-wrap text-ui leading-relaxed text-fg-muted">{p.intro}</p>}
      <AskLegalPortalLink slug={slug} />
      {p.types.length === 0 ? (
        <p className="mt-8 text-ui text-fg-muted">{t('noTypes')}</p>
      ) : (
        <RequestForm portal={p} slug={slug} onSubmitted={setSubmitted} />
      )}
    </section>
  );
}

// Same limits as the API (public intake request).
const schema = z.object({
  requesterName: z.string().trim().min(1).max(120),
  requesterEmail: z.string().trim().min(1).email().max(254),
  typeId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(10000),
  neededBy: z.string(), // Phase 13 — L1: optional "Needed by" date (yyyy-mm-dd)
});

function RequestForm({
  portal, slug, onSubmitted,
}: { portal: PublicIntakePortalDTO; slug: string; onSubmitted: (v: Submission) => void }) {
  const t = useTranslations('intake.portal');
  const form = useZodForm(schema, {
    defaultValues: { requesterName: '', requesterEmail: '', typeId: portal.types.length === 1 ? portal.types[0]!.id : '', title: '', description: '', neededBy: '' },
  });
  const tp = useTranslations('intake.p13');
  const typeId = form.watch('typeId');
  const [answers, setAnswers] = useState<IntakeAnswerState>({});
  const [files, setFiles] = useState<File[]>([]);
  const type = useMemo(() => portal.types.find((t) => t.id === typeId) ?? null, [portal.types, typeId]);
  useEffect(() => { setAnswers(type ? emptyAnswers(type.fields) : {}); }, [type?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      if (f.size > INTAKE_PUBLIC_MAX_FILE_BYTES) { form.setError('root', { message: t('fileTooLarge', { name: f.name }) }); continue; }
      if (next.length >= INTAKE_PUBLIC_MAX_FILES) { form.setError('root', { message: t('tooManyFiles', { count: INTAKE_PUBLIC_MAX_FILES }) }); break; }
      next.push(f);
    }
    setFiles(next);
  };

  const submit = async (v: z.output<typeof schema>) => {
    if (!type) return;
    try {
      const res = await api.upload<PublicIntakeSubmitResultDTO>(`/intake/public/${encodeURIComponent(slug)}/requests`, files, {
        requesterName: v.requesterName,
        requesterEmail: v.requesterEmail,
        typeId: type.id,
        title: v.title,
        description: v.description,
        answers: JSON.stringify(answersPayload(type.fields, answers)),
        ...(v.neededBy ? { neededBy: v.neededBy } : {}),
      });
      onSubmitted({ reference: res.reference, token: res.statusToken, emailed: res.emailed === true, email: v.requesterEmail });
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError ? e.message : t('sendFailed') });
    }
  };

  return (
    <Card className="mt-8"><Form form={form} className="space-y-7 p-5 sm:p-6" onSubmit={submit}>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="eyebrow mb-3 ">{t('aboutYou')}</legend>
        <FormField form={form} name="requesterName" label={t('yourName')} required>
          {(f) => <Input autoComplete="name" maxLength={120} {...f} />}
        </FormField>
        <FormField form={form} name="requesterEmail" label={t('workEmail')} hint={t('workEmailHint')} required>
          {(f) => <Input type="email" autoComplete="email" inputMode="email" maxLength={254} {...f} />}
        </FormField>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="eyebrow mb-3 ">{t('yourRequest')}</legend>
        <FormField form={form} name="typeId" label={t('whatHelp')} required>
          {(f) => (
            <Select {...f}>
              <option value="">{t('chooseOne')}</option>
              {portal.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          )}
        </FormField>
        {type?.description && <p className="text-sm text-fg-muted">{type.description}</p>}
        <FormField form={form} name="title" label={t('titleLabel')} required>
          {(f) => <Input maxLength={200} placeholder={t('titlePlaceholder')} {...f} />}
        </FormField>
        <FormField form={form} name="description" label={t('details')} hint={t('detailsHint')}>
          {(f) => <Textarea rows={5} maxLength={10000} {...f} />}
        </FormField>
        <FormField form={form} name="neededBy" label={tp('neededByLabel')} hint={tp('neededByHint')}>
          {(f) => <Input type="date" className="sm:w-48" min={new Date().toISOString().slice(0, 10)} {...f} />}
        </FormField>
        {type && <DynamicFields fields={type.fields} values={answers} onChange={(k, v) => setAnswers((a) => ({ ...a, [k]: v }))} idPrefix="portal" />}
      </fieldset>

      <fieldset>
        <legend className="eyebrow mb-3 ">{t('documents')}</legend>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-dashed border-border-strong px-3 py-2 text-ui text-fg-muted transition-colors hover:bg-surface-2 focus-within:ring-2 focus-within:ring-[var(--ring)]">
          <Paperclip className="h-4 w-4" aria-hidden />
          <span>{t('addFiles')}</span>
          <input type="file" multiple className="sr-only" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        </label>
        <p className="mt-1.5 text-xs text-fg-subtle">{t('upTo', { count: INTAKE_PUBLIC_MAX_FILES })}</p>
        {files.length > 0 && (
          <ul className="mt-2 space-y-1">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-raised px-2.5 py-1.5 text-ui">
                <span className="truncate">{f.name} <span className="text-fg-subtle">({formatBytes(f.size)})</span></span>
                <button type="button" aria-label={t('removeFile', { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))} className="rounded p-1 text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <FormRootError form={form} />
      <div className="flex flex-col-reverse gap-3 border-t border-border pt-5 sm:flex-row sm:justify-end">
        <SubmitButton form={form} size="lg" className="w-full sm:w-auto">{t('send')}</SubmitButton>
      </div>
    </Form></Card>
  );
}

function Submitted({ s, title }: { s: Submission; title: string }) {
  const t = useTranslations('intake.portal');
  const tp = useTranslations('intake.p13');
  const { reference, token } = s;
  const link = typeof window === 'undefined' ? `/portal/r/${token}` : `${window.location.origin}/portal/r/${token}`;
  return (
    <section aria-labelledby="submitted-heading" className="space-y-6">
      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-positive-soft text-positive"><MailCheck className="h-5 w-5" aria-hidden /></div>
      <div>
        <h1 id="submitted-heading" className="font-display text-3xl">{t('sentTitle')}</h1>
        <p className="mt-2 text-ui text-fg-muted">{t.rich('sentRef', { title, ref: reference, mono: (c) => <span className="font-mono text-fg">{c}</span> })}</p>
      </div>
      <Card className="p-5">
        <p className="text-ui font-medium">{t('saveLink')}</p>
        <p className="mt-1 text-ui text-fg-muted">{t('saveLinkDesc')}</p>
        <p className="mt-1 text-ui text-fg-muted">{s.emailed ? tp('linkEmailed', { email: s.email }) : tp('linkNotEmailed')}</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <Input readOnly value={link} aria-label={t('privateLink')} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <Button variant="secondary" onClick={() => {
            void navigator.clipboard?.writeText(link).then(() => toast.success(t('linkCopied')), () => toast.error(t('copyManually')));
          }}>
            <Copy className="h-4 w-4" aria-hidden />{t('copyLink')}
          </Button>
        </div>
      </Card>
      <Link href={`/portal/r/${token}`} className={buttonVariants({ variant: 'primary' })}>{t('openStatus')}</Link>
    </section>
  );
}

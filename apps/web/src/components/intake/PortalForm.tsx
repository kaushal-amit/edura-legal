'use client';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, Copy, MailCheck, Paperclip, X } from 'lucide-react';
import { toast } from 'sonner';
import { INTAKE_PUBLIC_MAX_FILE_BYTES, INTAKE_PUBLIC_MAX_FILES, type PublicIntakePortalDTO, type PublicIntakeSubmitResultDTO } from '@edura/shared';
import { Button, Card, EmptyState, Field, Input, Notice, Select, Skeleton, Textarea, buttonVariants } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { DynamicFields, answersPayload, emptyAnswers, type IntakeAnswerState } from './DynamicFields';

/** The public request form for one portal. No session is needed. */
export function PortalForm({ slug }: { slug: string }) {
  const t = useTranslations('intake.portal');
  const portal = useQuery<PublicIntakePortalDTO, ApiError>({
    queryKey: ['intake-public', slug],
    queryFn: () => api.get<PublicIntakePortalDTO>(`/intake/public/${encodeURIComponent(slug)}`),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [submitted, setSubmitted] = useState<{ reference: string; token: string } | null>(null);

  if (portal.isLoading) {
    return <div className="space-y-3" aria-busy="true"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-64 w-full" /></div>;
  }
  if (portal.isError || !portal.data) {
    return (
      <EmptyState icon={<CircleAlert />} title={t('unavailable')} description={t('unavailableDesc')} />
    );
  }
  const p = portal.data;

  if (submitted) return <Submitted reference={submitted.reference} token={submitted.token} title={p.title} />;

  return (
    <section aria-labelledby="portal-title">
      <h1 id="portal-title" className="font-display text-3xl">{p.title}</h1>
      {p.intro && <p className="mt-2 whitespace-pre-wrap text-ui leading-relaxed text-fg-muted">{p.intro}</p>}
      {p.types.length === 0 ? (
        <p className="mt-8 text-ui text-fg-muted">{t('noTypes')}</p>
      ) : (
        <RequestForm portal={p} slug={slug} onSubmitted={setSubmitted} />
      )}
    </section>
  );
}

function RequestForm({
  portal, slug, onSubmitted,
}: { portal: PublicIntakePortalDTO; slug: string; onSubmitted: (v: { reference: string; token: string }) => void }) {
  const t = useTranslations('intake.portal');
  const [typeId, setTypeId] = useState(portal.types.length === 1 ? portal.types[0]!.id : '');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [answers, setAnswers] = useState<IntakeAnswerState>({});
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const type = useMemo(() => portal.types.find((t) => t.id === typeId) ?? null, [portal.types, typeId]);

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      if (f.size > INTAKE_PUBLIC_MAX_FILE_BYTES) { setError(t('fileTooLarge', { name: f.name })); continue; }
      if (next.length >= INTAKE_PUBLIC_MAX_FILES) { setError(t('tooManyFiles', { count: INTAKE_PUBLIC_MAX_FILES })); break; }
      next.push(f);
    }
    setFiles(next);
  };

  const submit = async () => {
    setError(null);
    if (!name.trim()) { setError(t('enterName')); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError(t('enterEmail')); return; }
    if (!type) { setError(t('chooseType')); return; }
    if (!title.trim()) { setError(t('addTitle')); return; }
    setBusy(true);
    try {
      const res = await api.upload<PublicIntakeSubmitResultDTO>(`/intake/public/${encodeURIComponent(slug)}/requests`, files, {
        requesterName: name.trim(),
        requesterEmail: email.trim(),
        typeId: type.id,
        title: title.trim(),
        description: description.trim(),
        answers: JSON.stringify(answersPayload(type.fields, answers)),
      });
      onSubmitted({ reference: res.reference, token: res.statusToken });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('sendFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="mt-8"><form className="space-y-7 p-5 sm:p-6" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="eyebrow mb-3 ">{t('aboutYou')}</legend>
        <Field label={t('yourName')} htmlFor="portal-name">
          <Input id="portal-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
        <Field label={t('workEmail')} htmlFor="portal-email" hint={t('workEmailHint')}>
          <Input id="portal-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} />
        </Field>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="eyebrow mb-3 ">{t('yourRequest')}</legend>
        <Field label={t('whatHelp')} htmlFor="portal-type">
          <Select id="portal-type" value={typeId} onChange={(e) => { setTypeId(e.target.value); const t = portal.types.find((x) => x.id === e.target.value); setAnswers(t ? emptyAnswers(t.fields) : {}); }}>
            <option value="">{t('chooseOne')}</option>
            {portal.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        {type?.description && <p className="text-sm text-fg-muted">{type.description}</p>}
        <Field label={t('titleLabel')} htmlFor="portal-title-input">
          <Input id="portal-title-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t('titlePlaceholder')} />
        </Field>
        <Field label={t('details')} htmlFor="portal-desc" hint={t('detailsHint')}>
          <Textarea id="portal-desc" rows={5} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={10000} />
        </Field>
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

      {error && <Notice tone="critical">{error}</Notice>}
      <div className="flex flex-col-reverse gap-3 border-t border-border pt-5 sm:flex-row sm:justify-end">
        <Button type="submit" size="lg" loading={busy} className="w-full sm:w-auto">{t('send')}</Button>
      </div>
    </form></Card>
  );
}

function Submitted({ reference, token, title }: { reference: string; token: string; title: string }) {
  const t = useTranslations('intake.portal');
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

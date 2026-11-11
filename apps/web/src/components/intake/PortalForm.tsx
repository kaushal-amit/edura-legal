'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Copy, Paperclip, X } from 'lucide-react';
import { toast } from 'sonner';
import { INTAKE_PUBLIC_MAX_FILE_BYTES, INTAKE_PUBLIC_MAX_FILES, type PublicIntakePortalDTO, type PublicIntakeSubmitResultDTO } from '@edura/shared';
import { Button, Field, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { DynamicFields, answersPayload, emptyAnswers, type IntakeAnswerState } from './DynamicFields';

/** The public request form for one portal. No session is needed. */
export function PortalForm({ slug }: { slug: string }) {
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
      <div className="py-12 text-center">
        <h1 className="font-display text-2xl">This request form is not available</h1>
        <p className="mt-2 text-sm text-fg-muted">The link may be out of date. Ask your legal contact for the current one.</p>
      </div>
    );
  }
  const p = portal.data;

  if (submitted) return <Submitted reference={submitted.reference} token={submitted.token} title={p.title} />;

  return (
    <section aria-labelledby="portal-title">
      <h1 id="portal-title" className="font-display text-[30px] leading-tight">{p.title}</h1>
      {p.intro && <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-fg-muted">{p.intro}</p>}
      {p.types.length === 0 ? (
        <p className="mt-8 text-sm text-fg-muted">No request types are open right now.</p>
      ) : (
        <RequestForm portal={p} slug={slug} onSubmitted={setSubmitted} />
      )}
    </section>
  );
}

function RequestForm({
  portal, slug, onSubmitted,
}: { portal: PublicIntakePortalDTO; slug: string; onSubmitted: (v: { reference: string; token: string }) => void }) {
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
      if (f.size > INTAKE_PUBLIC_MAX_FILE_BYTES) { setError(`${f.name} is larger than 25 MB`); continue; }
      if (next.length >= INTAKE_PUBLIC_MAX_FILES) { setError(`You can attach up to ${INTAKE_PUBLIC_MAX_FILES} files`); break; }
      next.push(f);
    }
    setFiles(next);
  };

  const submit = async () => {
    setError(null);
    if (!name.trim()) { setError('Enter your name'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError('Enter a valid email address'); return; }
    if (!type) { setError('Choose what kind of help you need'); return; }
    if (!title.trim()) { setError('Add a short title'); return; }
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
      setError(e instanceof ApiError ? e.message : 'Your request could not be sent. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="mt-8 space-y-6" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-xs font-medium uppercase tracking-wide text-fg-subtle">About you</legend>
        <Field label="Your name" htmlFor="portal-name">
          <Input id="portal-name" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
        </Field>
        <Field label="Work email" htmlFor="portal-email" hint="We use this to show who the request is from. We do not send email from here.">
          <Input id="portal-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} />
        </Field>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="mb-3 text-xs font-medium uppercase tracking-wide text-fg-subtle">Your request</legend>
        <Field label="What do you need help with?" htmlFor="portal-type">
          <Select id="portal-type" value={typeId} onChange={(e) => { setTypeId(e.target.value); const t = portal.types.find((x) => x.id === e.target.value); setAnswers(t ? emptyAnswers(t.fields) : {}); }}>
            <option value="">Choose one…</option>
            {portal.types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
        </Field>
        {type?.description && <p className="text-sm text-fg-muted">{type.description}</p>}
        <Field label="Title" htmlFor="portal-title-input">
          <Input id="portal-title-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="A short name for your request" />
        </Field>
        <Field label="Details" htmlFor="portal-desc" hint="Context helps us reply faster. Include dates and names where you can.">
          <Textarea id="portal-desc" rows={5} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={10000} />
        </Field>
        {type && <DynamicFields fields={type.fields} values={answers} onChange={(k, v) => setAnswers((a) => ({ ...a, [k]: v }))} idPrefix="portal" />}
      </fieldset>

      <fieldset>
        <legend className="mb-3 text-xs font-medium uppercase tracking-wide text-fg-subtle">Documents</legend>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-[var(--radius)] border border-dashed border-border-strong px-3 py-2 text-sm text-fg-muted hover:bg-surface-2 focus-within:ring-2 focus-within:ring-[var(--ring)]">
          <Paperclip className="h-4 w-4" aria-hidden />
          <span>Add files</span>
          <input type="file" multiple className="sr-only" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        </label>
        <p className="mt-1.5 text-xs text-fg-subtle">Up to {INTAKE_PUBLIC_MAX_FILES} files, 25 MB each.</p>
        {files.length > 0 && (
          <ul className="mt-2 space-y-1">
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-2 rounded border border-border px-2.5 py-1.5 text-sm">
                <span className="truncate">{f.name} <span className="text-fg-subtle">({formatBytes(f.size)})</span></span>
                <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))} className="rounded p-1 text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
      <div className="flex flex-col-reverse gap-3 border-t border-border pt-5 sm:flex-row sm:justify-end">
        <Button type="submit" size="lg" loading={busy} className="w-full sm:w-auto">Send request</Button>
      </div>
    </form>
  );
}

function Submitted({ reference, token, title }: { reference: string; token: string; title: string }) {
  const link = typeof window === 'undefined' ? `/portal/r/${token}` : `${window.location.origin}/portal/r/${token}`;
  return (
    <section aria-labelledby="submitted-heading" className="space-y-5">
      <h1 id="submitted-heading" className="font-display text-[30px] leading-tight">Your request has been sent</h1>
      <p className="text-sm text-fg-muted">{title}. Your reference is <span className="font-mono text-fg">{reference}</span>.</p>
      <div className="rounded-lg border border-caution/50 bg-caution-soft/40 p-4">
        <p className="text-sm font-medium">Save this private link</p>
        <p className="mt-1 text-sm text-fg-muted">It is the only way to check progress or reply. We do not email it, and it is shown only once.</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <Input readOnly value={link} aria-label="Your private status link" className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <Button variant="secondary" onClick={() => {
            void navigator.clipboard?.writeText(link).then(() => toast.success('Link copied'), () => toast.error('Select the link and copy it manually'));
          }}>
            <Copy className="h-4 w-4" aria-hidden />Copy link
          </Button>
        </div>
      </div>
      <Link href={`/portal/r/${token}`} className="inline-block text-sm font-medium underline-offset-2 hover:underline">Open my request status</Link>
    </section>
  );
}

'use client';
// Phase 11 — B3: in-app support requests: the list (own / workspace / operator queue), the new-request form, and the
// request detail with comments, attachments and status actions.
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Download, LifeBuoy, Paperclip, Send } from 'lucide-react';
import { toast } from 'sonner';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { z } from 'zod';
import {
  CreateSupportRequestSchema, SUPPORT_CATEGORIES, SUPPORT_MAX_ATTACHMENTS, SUPPORT_OBJECT_TYPES, SUPPORT_SEVERITIES,
  type SupportCommentDTO, type SupportRequestDetailDTO, type SupportRequestSummaryDTO, type SupportSeverity, type SupportStatus,
} from '@edura/shared';
import {
  Avatar, Badge, Button, Card, Dialog, DialogContent, EmptyState, ErrorState, Input, Select, SkeletonRows, StatusDot, Table, TableBody, TableCell,
  TableContainer, TableHead, TableHeader, TableRow, Textarea, type Tone,
} from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

export const SEVERITY_TONE: Record<SupportSeverity, Tone> = { S1: 'negative', S2: 'caution', S3: 'info', S4: 'neutral' };
export const STATUS_TONE: Record<SupportStatus, Tone> = { open: 'caution', in_progress: 'info', waiting_on_customer: 'accent', resolved: 'positive', closed: 'neutral' };

export function SeverityBadge({ s }: { s: SupportSeverity }) {
  const t = useTranslations('p11.support');
  return <Badge variant="dot" tone={SEVERITY_TONE[s]}>{t(`severity.${s}`)}</Badge>;
}
export function StatusLabel({ s }: { s: SupportStatus }) {
  const t = useTranslations('p11.support');
  return <StatusDot tone={STATUS_TONE[s]} label={t(`status.${s}`)} />;
}

// ───────────────────────── list ─────────────────────────

export function SupportList({ scope, operator }: { scope: 'mine' | 'workspace' | 'operator'; operator?: boolean }) {
  const t = useTranslations('p11.support');
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const router = useRouter();
  const qc = useQueryClient();
  const [status, setStatus] = React.useState<'active' | '' | SupportStatus>(scope === 'operator' ? 'active' : '');
  const path = scope === 'operator' ? '/support/operator/requests' : `/support/requests?scope=${scope}`;
  const q = useQuery({
    queryKey: ['support', 'list', scope, status],
    queryFn: () => api.get<SupportRequestSummaryDTO[]>(`${path}${status ? `${path.includes('?') ? '&' : '?'}status=${status}` : ''}`),
    placeholderData: keepPreviousData,
  });
  const prefetch = (id: string) => qc.prefetchQuery({ queryKey: ['support', 'request', id], queryFn: () => api.get<SupportRequestDetailDTO>(`/support/requests/${id}`) });
  const rows = q.data ?? [];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select aria-label={t('filterStatus')} value={status} onChange={(e) => setStatus(e.target.value as typeof status)} className="w-48">
          <option value="">{t('filterAll')}</option>
          <option value="active">{t('filterActive')}</option>
          {(['open', 'in_progress', 'waiting_on_customer', 'resolved', 'closed'] as const).map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
        </Select>
      </div>
      {q.isLoading ? <SkeletonRows rows={4} /> : q.isError ? (
        <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : !rows.length ? (
        <Card><EmptyState compact icon={<LifeBuoy />} title={t('empty')} description={t('emptyDescription')} /></Card>
      ) : (
        <>
          {/* Phones: stacked cards */}
          <div className="flex flex-col gap-2 sm:hidden">
            {rows.map((r) => (
              <Link key={r.id} href={`/support/${r.id}`} onMouseEnter={() => prefetch(r.id)} className="rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                <Card interactive className="flex flex-col gap-1.5 p-3">
                  <div className="flex items-center justify-between gap-2 text-xs text-fg-subtle"><span className="font-mono">{r.reference}</span><SeverityBadge s={r.severity} /></div>
                  <div className="text-sm font-medium text-fg">{r.subject}</div>
                  <div className="flex items-center justify-between gap-2"><StatusLabel s={r.status} /><span className="text-2xs text-fg-subtle">{format.relativeTime(new Date(r.updatedAt), now)}</span></div>
                  {operator && <div className="text-2xs text-fg-subtle">{r.workspace.name}</div>}
                </Card>
              </Link>
            ))}
          </div>
          <TableContainer className="hidden sm:block">
            <Table>
              <TableHeader><TableRow>
                <TableHead>{t('cols.reference')}</TableHead><TableHead>{t('cols.subject')}</TableHead>
                {operator && <TableHead>{t('cols.workspace')}</TableHead>}
                <TableHead>{t('cols.severity')}</TableHead><TableHead>{t('cols.status')}</TableHead><TableHead>{t('cols.updated')}</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id} interactive onClick={() => router.push(`/support/${r.id}`)} onMouseEnter={() => prefetch(r.id)}>
                    <TableCell className="font-mono text-xs">{r.reference}</TableCell>
                    <TableCell>
                      <Link href={`/support/${r.id}`} className="font-medium text-fg hover:underline" onClick={(e) => e.stopPropagation()}>{r.subject}</Link>
                      <div className="text-2xs text-fg-subtle">{t(`category.${r.category}`)}{r.createdBy ? ` · ${r.createdBy.name}` : ''}{r.commentCount ? ` · ${t('commentCount', { count: r.commentCount })}` : ''}</div>
                    </TableCell>
                    {operator && <TableCell>{r.workspace.name}</TableCell>}
                    <TableCell><SeverityBadge s={r.severity} /></TableCell>
                    <TableCell><StatusLabel s={r.status} /></TableCell>
                    <TableCell className="whitespace-nowrap text-fg-muted">{format.relativeTime(new Date(r.updatedAt), now)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </>
      )}
    </div>
  );
}

// ───────────────────────── new request ─────────────────────────

const newSchema = CreateSupportRequestSchema;

export function NewSupportRequestDialog({ open, onOpenChange, defaults }: {
  open: boolean; onOpenChange: (v: boolean) => void; defaults?: { objectLink?: string; objectType?: string };
}) {
  const t = useTranslations('p11.support');
  const qc = useQueryClient();
  const router = useRouter();
  const [files, setFiles] = React.useState<File[]>([]);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const form = useZodForm(newSchema, {
    defaultValues: { subject: '', description: '', severity: 'S3', category: 'question', objectType: (defaults?.objectType ?? '') as never, objectLink: defaults?.objectLink ?? '' },
  });
  React.useEffect(() => {
    if (open) { form.reset({ subject: '', description: '', severity: 'S3', category: 'question', objectType: (defaults?.objectType ?? '') as never, objectLink: defaults?.objectLink ?? '' }); setFiles([]); }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const create = useMutation({
    mutationFn: (v: z.output<typeof newSchema>) => {
      const extra: Record<string, string> = { subject: v.subject, description: v.description, severity: v.severity, category: v.category };
      if (v.objectType) extra.objectType = v.objectType;
      if (v.objectLink) extra.objectLink = v.objectLink;
      return api.upload<SupportRequestDetailDTO>('/support/requests', files, extra);
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['support'] });
      toast.success(t('form.created', { reference: r.reference }));
      onOpenChange(false);
      router.push(`/support/${r.id}`);
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent title={t('form.title')} description={t('form.description')} className="w-[min(640px,calc(100vw-32px))] max-h-[85dvh]">
          <Form form={form} onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)} className="flex flex-col gap-4">
            <FormField form={form} name="subject" label={t('fields.subject')} required>{(f) => <Input maxLength={200} className="text-base sm:text-ui" {...f} />}</FormField>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField form={form} name="severity" label={t('fields.severity')} hint={t(`severityHint.${(form.watch('severity') ?? 'S3') as SupportSeverity}`)} required>
                {(f) => <Select {...f}>{SUPPORT_SEVERITIES.map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}</Select>}
              </FormField>
              <FormField form={form} name="category" label={t('fields.category')} required>
                {(f) => <Select {...f}>{SUPPORT_CATEGORIES.map((c) => <option key={c} value={c}>{t(`category.${c}`)}</option>)}</Select>}
              </FormField>
            </div>
            <FormField form={form} name="description" label={t('fields.description')} hint={t('fields.descriptionHint')} required>
              {(f) => <Textarea rows={6} maxLength={10_000} className="text-base sm:text-ui" {...f} />}
            </FormField>
            <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
              <FormField form={form} name="objectType" label={t('fields.objectType')}>
                {(f) => <Select {...f}><option value="">{t('fields.none')}</option>{SUPPORT_OBJECT_TYPES.map((o) => <option key={o} value={o}>{t(`objectType.${o}`)}</option>)}</Select>}
              </FormField>
              <FormField form={form} name="objectLink" label={t('fields.objectLink')} hint={t('fields.objectLinkHint')}>
                {(f) => <Input placeholder="/vault/…" className="text-base sm:text-ui" {...f} />}
              </FormField>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-fg-muted">{t('fields.attachments')}</span>
              <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { setFiles((cur) => [...cur, ...Array.from(e.target.files ?? [])].slice(0, SUPPORT_MAX_ATTACHMENTS)); e.target.value = ''; }} />
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" size="sm" variant="secondary" onClick={() => fileRef.current?.click()} disabled={files.length >= SUPPORT_MAX_ATTACHMENTS}><Paperclip className="h-3.5 w-3.5" />{t('fields.attach')}</Button>
                {files.map((f, i) => (
                  <Badge key={`${f.name}-${i}`} variant="outline" className="max-w-[220px]">
                    <span className="truncate">{f.name}</span>
                    <button type="button" aria-label={t('fields.removeFile', { name: f.name })} onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} className="ml-0.5 text-fg-subtle hover:text-fg">×</button>
                  </Badge>
                ))}
              </div>
              <p className="text-xs text-fg-subtle">{t('fields.attachmentsHint', { max: SUPPORT_MAX_ATTACHMENTS })}</p>
            </div>
            <FormRootError form={form} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
              <SubmitButton form={form} loading={create.isPending}>{t('form.submit')}</SubmitButton>
            </div>
          </Form>
        </DialogContent>
      )}
    </Dialog>
  );
}

// ───────────────────────── detail ─────────────────────────

const commentSchema = z.object({ body: z.string().trim().min(1).max(10_000) });

function Comment({ c }: { c: SupportCommentDTO }) {
  const t = useTranslations('p11.support.detail');
  const format = useFormatter();
  return (
    <li className="flex gap-3">
      <Avatar name={c.authorName} size="sm" />
      <div className={cn('min-w-0 flex-1 rounded-lg border px-3 py-2.5', c.fromSupport ? 'border-accent/30 bg-accent-soft/40' : 'border-border bg-surface')}>
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
          <span className="font-medium text-fg">{c.authorName}</span>
          {c.fromSupport && <Badge tone="accent">{t('support')}</Badge>}
          <span>{format.dateTime(new Date(c.createdAt), { dateStyle: 'medium', timeStyle: 'short' })}</span>
        </div>
        <p className="mt-1 whitespace-pre-wrap break-words text-ui leading-relaxed text-fg">{c.body}</p>
      </div>
    </li>
  );
}

export function SupportDetailView({ id, isAdmin }: { id: string; isAdmin: boolean }) {
  const t = useTranslations('p11.support');
  const td = useTranslations('p11.support.detail');
  const format = useFormatter();
  const qc = useQueryClient();
  const key = ['support', 'request', id] as const;
  const q = useQuery({ queryKey: key, queryFn: () => api.get<SupportRequestDetailDTO>(`/support/requests/${id}`) });
  const form = useZodForm(commentSchema, { defaultValues: { body: '' } });
  const comment = useMutation({
    mutationFn: (v: z.output<typeof commentSchema>) => api.post<SupportCommentDTO>(`/support/requests/${id}/comments`, v),
    onSuccess: () => { form.reset({ body: '' }); qc.invalidateQueries({ queryKey: ['support'] }); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const update = useMutation({
    mutationFn: (p: { status?: SupportStatus; severity?: SupportSeverity }) => api.patch<SupportRequestDetailDTO>(`/support/requests/${id}`, p),
    onMutate: async (p) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<SupportRequestDetailDTO>(key);
      if (prev) qc.setQueryData<SupportRequestDetailDTO>(key, { ...prev, ...p });
      return { prev };
    },
    onError: (e, _p, ctx) => { if (ctx?.prev) qc.setQueryData(key, ctx.prev); toast.error(errorMessage(e)); },
    onSettled: () => qc.invalidateQueries({ queryKey: ['support'] }),
  });
  const fileRef = React.useRef<HTMLInputElement>(null);
  const attach = useMutation({
    mutationFn: (files: File[]) => api.upload<SupportRequestDetailDTO>(`/support/requests/${id}/attachments`, files),
    onSuccess: (d) => qc.setQueryData(key, d),
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading) return <div className="flex flex-col gap-4"><SkeletonRows rows={2} /><SkeletonRows rows={4} /></div>;
  if (q.isError || !q.data) return <ErrorState title={td('notFound')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const r = q.data;
  const closed = r.status === 'resolved' || r.status === 'closed';
  const staff = r.viewerIsOperator || isAdmin;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex min-w-0 flex-col gap-6">
        <Card className="p-4">
          <div className="eyebrow mb-2">{td('description')}</div>
          <p className="whitespace-pre-wrap break-words text-ui leading-relaxed text-fg">{r.description}</p>
        </Card>
        <section aria-labelledby="support-comments">
          <h2 id="support-comments" className="mb-3 font-display text-lg">{td('comments')}</h2>
          {r.comments.length ? <ul className="flex flex-col gap-3">{r.comments.map((c) => <Comment key={c.id} c={c} />)}</ul>
            : <p className="text-ui text-fg-muted">{td('noComments')}</p>}
          <Form form={form} onSubmit={(v) => comment.mutateAsync(v).catch(() => undefined)} className="mt-4 flex flex-col gap-2">
            <FormField form={form} name="body" label={td('addComment')}>
              {(f) => <Textarea rows={3} placeholder={td('commentPlaceholder')} className="text-base sm:text-ui" {...f} />}
            </FormField>
            <FormRootError form={form} />
            <div className="flex justify-end"><SubmitButton form={form} loading={comment.isPending}><Send className="h-3.5 w-3.5" />{td('send')}</SubmitButton></div>
          </Form>
        </section>
      </div>
      <aside className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4 text-ui">
          <div className="flex items-center justify-between gap-2"><span className="text-fg-subtle">{t('cols.status')}</span><StatusLabel s={r.status} /></div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-fg-subtle">{t('cols.severity')}</span>
            {staff ? (
              <Select aria-label={td('changeSeverity')} value={r.severity} onChange={(e) => update.mutate({ severity: e.target.value as SupportSeverity })} className="w-36">
                {SUPPORT_SEVERITIES.map((s) => <option key={s} value={s}>{t(`severity.${s}`)}</option>)}
              </Select>
            ) : <SeverityBadge s={r.severity} />}
          </div>
          <div className="flex items-center justify-between gap-2"><span className="text-fg-subtle">{t('fields.category')}</span><span>{t(`category.${r.category}`)}</span></div>
          {r.createdBy && <div className="flex items-center justify-between gap-2"><span className="text-fg-subtle">{td('openedBy')}</span><span className="truncate">{r.createdBy.name}</span></div>}
          <div className="text-xs text-fg-subtle">
            {r.firstResponseAt
              ? td('responded', { date: format.dateTime(new Date(r.firstResponseAt), { dateStyle: 'medium', timeStyle: 'short' }) })
              : r.responseDueAt ? td('responseDue', { date: format.dateTime(new Date(r.responseDueAt), { dateStyle: 'medium', timeStyle: 'short' }) }) : null}
          </div>
          {r.object.link && (
            <Link href={r.object.link} className="inline-flex items-center gap-1 text-accent hover:underline">
              {td('affected')}{r.object.type ? `: ${t(`objectType.${r.object.type}`)}` : ''}<ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          )}
          {r.canManage && (
            <div className="flex flex-wrap gap-2 border-t border-border pt-3">
              {!closed && <Button size="sm" variant="secondary" loading={update.isPending} onClick={() => update.mutate({ status: 'resolved' })}>{td('resolve')}</Button>}
              {closed && <Button size="sm" variant="secondary" onClick={() => update.mutate({ status: 'open' })}>{td('reopen')}</Button>}
              {staff && !closed && r.status !== 'in_progress' && <Button size="sm" variant="ghost" onClick={() => update.mutate({ status: 'in_progress' })}>{td('markInProgress')}</Button>}
              {r.viewerIsOperator && !closed && r.status !== 'waiting_on_customer' && <Button size="sm" variant="ghost" onClick={() => update.mutate({ status: 'waiting_on_customer' })}>{td('waitingOnCustomer')}</Button>}
              {r.status !== 'closed' && <Button size="sm" variant="ghost" onClick={() => update.mutate({ status: 'closed' })}>{td('close')}</Button>}
            </div>
          )}
        </Card>
        <Card className="flex flex-col gap-2 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="eyebrow">{td('attachments')}</span>
            {!r.viewerIsOperator && r.attachments.length < SUPPORT_MAX_ATTACHMENTS && (
              <>
                <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length) attach.mutate(f); }} />
                <Button size="sm" variant="ghost" loading={attach.isPending} onClick={() => fileRef.current?.click()}><Paperclip className="h-3.5 w-3.5" />{t('fields.attach')}</Button>
              </>
            )}
          </div>
          {r.attachments.length ? r.attachments.map((a) => (
            <a key={a.id} href={api.url(`/support/requests/${r.id}/attachments/${a.id}`)} download className="flex items-center gap-2 rounded-md px-1.5 py-1 text-ui text-fg hover:bg-surface-2">
              <Download className="h-3.5 w-3.5 shrink-0 text-fg-subtle" /><span className="truncate">{a.name}</span>
            </a>
          )) : <p className="text-xs text-fg-subtle">{td('noAttachments')}</p>}
        </Card>
      </aside>
    </div>
  );
}

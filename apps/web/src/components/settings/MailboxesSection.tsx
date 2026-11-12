'use client';
// Phase 5 — Settings → Mailboxes (personal): connect Gmail or Outlook, browse and search threads, summarise one with
// AI, and file it (.eml + attachments) to a matter or a Vault project. Owned by agent L.
import { useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Archive, Bell, Inbox, Mail, Paperclip, Plus, Search, Sparkles, Unplug } from 'lucide-react';
import {
  MAIL_PROVIDER_LABELS,
  type AddinEmailSummaryDTO, type MailFilingDTO, type MailProviderDTO, type MailProviderName, type MailThreadDTO, type MailThreadListDTO,
  type MailboxConnectionDTO, type MatterSummaryDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { SettingsSection } from '@/components/ui';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Spinner, Switch } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { z } from 'zod';
import { confirmAsync } from '@/components/common/confirm';

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const tone = (s: string) => (s === 'active' ? 'positive' : s === 'expired' ? 'caution' : 'negative') as 'positive' | 'caution' | 'negative';
const enc = (id: string) => encodeURIComponent(id);

const fileSchema = z.object({
  target: z.enum(['matter', 'project']),
  matterId: z.string(),
  projectId: z.string(),
  includeAttachments: z.boolean(),
}).superRefine((v, ctx) => {
  if (v.target === 'matter' && !v.matterId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['matterId'], message: 'validation.choose' });
  if (v.target === 'project' && !v.projectId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['projectId'], message: 'validation.choose' });
});

function FileDialog({ open, onOpenChange, connection, thread }: { open: boolean; onOpenChange: (o: boolean) => void; connection: MailboxConnectionDTO; thread: MailThreadDTO }) {
  const tm = useTranslations('settingsL.mailboxes');
  const qc = useQueryClient();
  const form = useZodForm(fileSchema, { defaultValues: { target: 'matter' as const, matterId: '', projectId: '', includeAttachments: true } });
  const target = form.watch('target');
  const matters = useQuery({ queryKey: ['matters', 'open'], enabled: open, queryFn: () => api.get<MatterSummaryDTO[]>('/matters?status=open') });
  const projects = useProjects(open);
  const withProject = (matters.data ?? []).filter((m) => m.projectId);
  const attachments = thread.messages.reduce((n, m) => n + m.attachments.length, 0);

  const file = useMutation({
    mutationFn: (v: z.output<typeof fileSchema>) => api.post<MailFilingDTO>(`/mail/connections/${connection.id}/threads/${enc(thread.id)}/file`, {
      ...(v.target === 'matter' ? { matterId: v.matterId } : { projectId: v.projectId }), includeAttachments: v.includeAttachments,
    }),
    onSuccess: (f) => {
      toast.success(tm('filingTo', { name: f.matter?.name ?? f.project?.name ?? 'Vault' }));
      qc.invalidateQueries({ queryKey: ['mail', 'thread', connection.id, thread.id] });
      onOpenChange(false);
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tm('fileTitle')} description={tm('fileDescription')} className="w-[min(480px,calc(100vw-32px))]">
        <Form form={form} className="flex flex-col gap-4" onSubmit={(v) => file.mutateAsync(v).catch(() => undefined)}>
          <div className="flex gap-4 text-sm" role="radiogroup" aria-label={tm('destination')}>
            <label className="flex items-center gap-2"><input type="radio" value="matter" {...form.register('target')} /> {tm('aMatter')}</label>
            <label className="flex items-center gap-2"><input type="radio" value="project" {...form.register('target')} /> {tm('aVaultProject')}</label>
          </div>
          {target === 'matter' ? (
            <FormField form={form} name="matterId" label={tm('matterLabel')} hint={matters.data && !withProject.length ? tm('noMatterProject') : tm('filesGoInto')} required>
              {(f) => (
                <Select {...f}>
                  <option value="">{tm('chooseMatter')}</option>
                  {withProject.map((m) => <option key={m.id} value={m.id}>{m.matterNumber ? `${m.matterNumber} · ` : ''}{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
                </Select>
              )}
            </FormField>
          ) : (
            <FormField form={form} name="projectId" label={tm('vaultProjectLabel')} required>
              {(f) => (
                <Select {...f}>
                  <option value="">{tm('chooseProject')}</option>
                  {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              )}
            </FormField>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={form.watch('includeAttachments')} onCheckedChange={(v) => form.setValue('includeAttachments', v === true, { shouldDirty: true })} aria-label={tm('includeAttachments')} />
            {tm('includeAttachmentsCount', { count: attachments })}
          </label>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tm('cancel')}</Button>
            <SubmitButton form={form}><Archive className="h-4 w-4" /> {tm('fileThread')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

function SummaryPanel({ s }: { s: AddinEmailSummaryDTO }) {
  const tm = useTranslations('settingsL.mailboxes');
  return (
    <div className="rounded-md border border-border bg-surface-2 p-3 text-sm">
      <p className="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-fg-muted"><Sparkles className="h-3.5 w-3.5" aria-hidden /> {tm('summary')} <span className="normal-case tracking-normal text-fg-subtle">· {tm('aiGenerated')}</span></p>
      <p className="leading-relaxed">{s.summary}</p>
      {s.keyPoints.length > 0 && (<><p className="mt-2 text-xs font-medium text-fg-muted">{tm('keyPoints')}</p><ul className="ml-4 list-disc">{s.keyPoints.map((k, i) => <li key={i}>{k}</li>)}</ul></>)}
      {s.actionItems.length > 0 && (<><p className="mt-2 text-xs font-medium text-fg-muted">{tm('actionItems')}</p><ul className="ml-4 list-disc">{s.actionItems.map((k, i) => <li key={i}>{k}</li>)}</ul></>)}
      {s.needsJudgment && (
        <p className="mt-2 rounded bg-caution-soft px-2 py-1.5 text-xs text-caution">
          {tm('needsJudgement')}{s.judgmentReasons.length ? `: ${s.judgmentReasons.join('; ')}` : ''}
        </p>
      )}
    </div>
  );
}

function ThreadView({ connection, threadId }: { connection: MailboxConnectionDTO; threadId: string }) {
  const tm = useTranslations('settingsL.mailboxes');
  const [filing, setFiling] = useState(false);
  const thread = useQuery({
    queryKey: ['mail', 'thread', connection.id, threadId],
    queryFn: () => api.get<MailThreadDTO>(`/mail/connections/${connection.id}/threads/${enc(threadId)}`),
    // Poll while a filing is in progress.
    refetchInterval: (q) => (q.state.data?.filings.some((f) => f.status === 'queued') ? 2500 : false),
  });
  const summary = useMutation({
    mutationFn: () => api.post<AddinEmailSummaryDTO>(`/mail/connections/${connection.id}/threads/${enc(threadId)}/summary`),
    onError: (e) => toast.error(errorMessage(e)),
  });
  useEffect(() => { summary.reset(); }, [threadId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (thread.isLoading) return <Skeleton className="h-64 rounded-md" />;
  if (thread.isError) return <p className="text-sm text-negative">{errorMessage(thread.error)}</p>;
  const t = thread.data!;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h4 className="min-w-0 text-sm font-semibold leading-snug">{t.subject}</h4>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" loading={summary.isPending} onClick={() => summary.mutate()}><Sparkles className="h-3.5 w-3.5" /> {tm('summarise')}</Button>
          <Button size="sm" onClick={() => setFiling(true)}><Archive className="h-3.5 w-3.5" /> {tm('fileTitle')}</Button>
        </div>
      </div>
      {t.filings.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {t.filings.slice(0, 3).map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-2 text-fg-muted">
              <Badge variant="dot" tone={f.status === 'filed' ? 'positive' : f.status === 'queued' ? 'neutral' : 'negative'}>{f.status === 'queued' ? tm('filingEllipsis') : f.status}</Badge>
              <span>{f.matter ? tm('matterName', { name: f.matter.name }) : f.project?.name}{f.status === 'filed' ? ` · ${tm('fileCount', { count: f.fileIds.length })}` : ''} · {fmt(f.createdAt)}{f.filedBy ? ` ${tm('byName', { name: f.filedBy.name })}` : ''}</span>
              {f.error && <span className="text-negative">{f.error}</span>}
            </li>
          ))}
        </ul>
      )}
      {summary.data && <SummaryPanel s={summary.data} />}
      <ol className="flex flex-col gap-2">
        {t.messages.map((m) => (
          <li key={m.id} className="rounded-md border border-border px-3 py-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-fg-muted">
              <span className="truncate font-medium text-fg">{m.from}</span>
              <span>{fmt(m.date)}</span>
            </div>
            {(m.to.length > 0 || m.cc.length > 0) && <p className="truncate text-xs text-fg-subtle">{tm('toList', { list: m.to.join(', ') })}{m.cc.length ? ` · ${tm('ccList', { list: m.cc.join(', ') })}` : ''}</p>}
            <p className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed">{m.body || <span className="text-fg-subtle">{tm('noText')}</span>}</p>
            {m.attachments.length > 0 && (
              <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
                <Paperclip className="h-3 w-3" aria-hidden /> {m.attachments.map((a) => a.name).join(', ')}
              </p>
            )}
          </li>
        ))}
      </ol>
      {filing && <FileDialog open={filing} onOpenChange={setFiling} connection={connection} thread={t} />}
    </div>
  );
}

function MailboxBrowser({ connection }: { connection: MailboxConnectionDTO }) {
  const tm = useTranslations('settingsL.mailboxes');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const threads = useInfiniteQuery({
    queryKey: ['mail', 'threads', connection.id, search],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api.get<MailThreadListDTO>(`/mail/connections/${connection.id}/threads?limit=20${search ? `&q=${enc(search)}` : ''}${pageParam ? `&pageToken=${enc(pageParam)}` : ''}`),
    getNextPageParam: (last) => last.nextPageToken ?? undefined,
  });
  const list = threads.data?.pages.flatMap((p) => p.threads) ?? [];
  return (
    <div className="grid gap-4 border-t border-border p-4 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-2">
        <form method="post" className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setSelected(null); setSearch(q.trim()); }}>
          <Input aria-label={tm('searchMail')} placeholder={connection.provider === 'gmail' ? tm('searchGmail') : tm('searchMail')} value={q} onChange={(e) => setQ(e.target.value)} className="h-8 text-sm" />
          <Button type="submit" size="sm" variant="secondary" aria-label={tm('search')}><Search className="h-3.5 w-3.5" /></Button>
        </form>
        {threads.isLoading && <Skeleton className="h-48 rounded-md" />}
        {threads.isError && <p className="text-sm text-negative">{errorMessage(threads.error)}</p>}
        {threads.data && list.length === 0 && <p className="py-4 text-center text-sm text-fg-muted">{search ? tm('noThreadsMatch') : tm('noThreads')}</p>}
        <ul className="flex max-h-[520px] flex-col overflow-y-auto rounded-md border border-border">
          {list.map((th) => (
            <li key={th.id}>
              <button
                type="button"
                onClick={() => setSelected(th.id)}
                aria-current={selected === th.id}
                className={cn('flex w-full flex-col gap-0.5 border-b border-border px-3 py-2 text-left last:border-b-0 hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', selected === th.id && 'bg-surface-2')}
              >
                <span className="flex items-center justify-between gap-2 text-xs text-fg-muted">
                  <span className="truncate">{th.from}</span>
                  <span className="shrink-0">{fmt(th.date)}</span>
                </span>
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <span className="truncate">{th.subject}</span>
                  {th.messageCount > 1 && <span className="shrink-0 text-xs font-normal text-fg-subtle">{th.messageCount}</span>}
                  {th.hasAttachments && <Paperclip className="h-3 w-3 shrink-0 text-fg-subtle" aria-label={tm('hasAttachments')} />}
                  {th.filed && <Badge variant="dot" tone="positive" className="shrink-0">{tm('filed')}</Badge>}
                </span>
                <span className="truncate text-xs text-fg-subtle">{th.snippet}</span>
              </button>
            </li>
          ))}
        </ul>
        {threads.hasNextPage && <Button size="sm" variant="ghost" loading={threads.isFetchingNextPage} onClick={() => threads.fetchNextPage()}>{tm('loadMore')}</Button>}
      </div>
      <div className="min-w-0">
        {selected ? <ThreadView connection={connection} threadId={selected} /> : (
          <EmptyState icon={<Inbox className="h-7 w-7" />} title={tm('pickThread')} description={tm('pickThreadDescription')} />
        )}
      </div>
    </div>
  );
}

export function MailboxesSection() {
  const tm = useTranslations('settingsL.mailboxes');
  const qc = useQueryClient();
  const router = useRouter();
  const params = useSearchParams();
  const pathname = usePathname();
  const providers = useQuery({ queryKey: ['mail', 'providers'], queryFn: () => api.get<MailProviderDTO[]>('/mail/providers') });
  const connections = useQuery({ queryKey: ['mail', 'connections'], queryFn: () => api.get<MailboxConnectionDTO[]>('/mail/connections'), refetchInterval: 60_000 });
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    const ok = params.get('mail');
    const err = params.get('mail_error');
    if (!ok && !err) return;
    if (ok === 'connected') toast.success(tm('connected'));
    if (err) toast.error(err.slice(0, 200));
    const next = new URLSearchParams(params.toString());
    next.delete('mail');
    next.delete('mail_error');
    router.replace(`${pathname}${next.toString() ? `?${next.toString()}` : ''}`, { scroll: false });
  }, [params, router, pathname]);

  useEffect(() => {
    const first = connections.data?.find((c) => c.status === 'active');
    if (!openId && first) setOpenId(first.id);
  }, [connections.data, openId]);

  const connect = useMutation({
    mutationFn: (p: MailProviderName) => api.post<{ url: string }>(`/mail/oauth/${p}/start`),
    onSuccess: (r) => { window.location.href = r.url; },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => api.del(`/mail/connections/${id}`),
    onSuccess: () => { toast.success(tm('disconnected')); setOpenId(null); qc.invalidateQueries({ queryKey: ['mail'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const push = useMutation({
    mutationFn: (a: { id: string; enabled: boolean }) => api.put<MailboxConnectionDTO>(`/mail/connections/${a.id}/push`, { enabled: a.enabled }),
    onSuccess: (r) => { toast.success(r.push.enabled ? tm('notificationsOn') : tm('notificationsOff')); qc.invalidateQueries({ queryKey: ['mail', 'connections'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const pushAvailable = (p: MailProviderName) => providers.data?.find((x) => x.provider === p)?.pushAvailable ?? false;
  const open = connections.data?.find((c) => c.id === openId && c.status === 'active');

  return (
    <SettingsSection
        title={tm('title')}
        description={tm('description')}>
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="text-sm font-semibold">{tm('connectedMailboxes')}</h3>
          </div>
          <div className="flex flex-wrap gap-2">
            {providers.data?.map((p) => (
              <Button key={p.provider} size="sm" variant="secondary" disabled={!p.configured} loading={connect.isPending && connect.variables === p.provider}
                title={p.configured ? undefined : tm('notConfiguredServer')} onClick={() => connect.mutate(p.provider)}>
                <Plus className="h-4 w-4" /> {p.label}{!p.configured && ` ${tm('notConfiguredSuffix')}`}
              </Button>
            ))}
          </div>
        </div>
        <div className="border-t border-border px-4 py-3">
          {connections.isLoading && <Skeleton className="h-12 rounded-md" />}
          {connections.isError && <p className="text-sm text-negative">{errorMessage(connections.error)}</p>}
          {connections.data?.length === 0 && <p className="text-sm text-fg-muted">{tm('noMailboxes')}</p>}
          <ul className="flex flex-col gap-2">
            {connections.data?.map((c) => (
              <li key={c.id} className={cn('flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2', c.id === openId ? 'border-accent' : 'border-border')}>
                <button type="button" className="min-w-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => setOpenId(c.id)} disabled={c.status !== 'active'}>
                  <span className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{MAIL_PROVIDER_LABELS[c.provider]}</span>
                    <span className="truncate text-fg-muted">{c.accountEmail}</span>
                    <Badge variant="dot" tone={tone(c.status)}>{c.status}</Badge>
                    {c.push.newMessages > 0 && <Badge tone="accent">{tm('newCount', { count: c.push.newMessages })}</Badge>}
                  </span>
                  <span className="block text-xs text-fg-muted">
                    {tm('filedCount', { count: c.filings })}{c.error ? ` · ${c.error}` : ''}{c.push.error ? ` · ${tm('notificationsError', { error: c.push.error })}` : ''}
                  </span>
                </button>
                <div className="flex flex-wrap items-center gap-3">
                  {c.status === 'active' && (
                    <label className={cn('flex items-center gap-2 text-xs', !pushAvailable(c.provider) && 'opacity-55')} title={pushAvailable(c.provider) ? tm('countNewMail') : tm('notAvailableServer')}>
                      <Bell className="h-3.5 w-3.5" aria-hidden />
                      <Switch checked={c.push.enabled} disabled={!pushAvailable(c.provider) || push.isPending} onCheckedChange={(v) => push.mutate({ id: c.id, enabled: v })} aria-label={tm('newMailNotifications')} />
                    </label>
                  )}
                  {c.status !== 'active' && <Button size="sm" variant="secondary" onClick={() => connect.mutate(c.provider)}>{tm('reconnect')}</Button>}
                  <Button size="sm" variant="ghost" onClick={() => { void confirmAsync(tm('disconnectConfirm')).then((ok) => { if (ok) disconnect.mutate(c.id); }); }}><Unplug className="h-4 w-4" /> {tm('disconnect')}</Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
        {open && <MailboxBrowser key={open.id} connection={open} />}
        {connections.data && connections.data.length > 0 && !open && (
          <div className="flex items-center justify-center gap-2 border-t border-border px-4 py-6 text-sm text-fg-muted"><Spinner className="h-4 w-4" /> {tm('chooseActive')}</div>
        )}
      </Card>
    </SettingsSection>
  );
}

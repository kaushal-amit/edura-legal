'use client';
// Phase 5 — Settings → Mailboxes (personal): connect Gmail or Outlook, browse and search threads, summarise one with
// AI, and file it (.eml + attachments) to a matter or a Vault project. Owned by agent L.
import { useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, Bell, Inbox, Mail, Paperclip, Plus, Search, Sparkles, Unplug } from 'lucide-react';
import {
  MAIL_PROVIDER_LABELS,
  type AddinEmailSummaryDTO, type MailFilingDTO, type MailProviderDTO, type MailProviderName, type MailThreadDTO, type MailThreadListDTO,
  type MailboxConnectionDTO, type MatterSummaryDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import {
  Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Spinner, Switch,
} from '@/components/ui';
import { SectionHeading } from './ProfileMemory';

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const tone = (s: string) => (s === 'active' ? 'positive' : s === 'expired' ? 'caution' : 'negative') as 'positive' | 'caution' | 'negative';
const enc = (id: string) => encodeURIComponent(id);

function FileDialog({ open, onOpenChange, connection, thread }: { open: boolean; onOpenChange: (o: boolean) => void; connection: MailboxConnectionDTO; thread: MailThreadDTO }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<'matter' | 'project'>('matter');
  const [matterId, setMatterId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [includeAttachments, setIncludeAttachments] = useState(true);
  const matters = useQuery({ queryKey: ['matters', 'open'], enabled: open, queryFn: () => api.get<MatterSummaryDTO[]>('/matters?status=open') });
  const projects = useProjects(open);
  const withProject = (matters.data ?? []).filter((m) => m.projectId);
  const attachments = thread.messages.reduce((n, m) => n + m.attachments.length, 0);

  const file = useMutation({
    mutationFn: () => api.post<MailFilingDTO>(`/mail/connections/${connection.id}/threads/${enc(thread.id)}/file`, {
      ...(target === 'matter' ? { matterId } : { projectId }), includeAttachments,
    }),
    onSuccess: (f) => {
      toast.success(`Filing to ${f.matter?.name ?? f.project?.name ?? 'Vault'}…`);
      qc.invalidateQueries({ queryKey: ['mail', 'thread', connection.id, thread.id] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="File to matter" description="Saves the whole thread as an .eml file (and its attachments) in Vault, where it is indexed for Assist.">
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); file.mutate(); }}>
          <div className="flex gap-4 text-sm" role="radiogroup" aria-label="Destination">
            <label className="flex items-center gap-2"><input type="radio" name="target" checked={target === 'matter'} onChange={() => setTarget('matter')} /> A matter</label>
            <label className="flex items-center gap-2"><input type="radio" name="target" checked={target === 'project'} onChange={() => setTarget('project')} /> A Vault project</label>
          </div>
          {target === 'matter' ? (
            <Field label="Matter" htmlFor="file-matter" hint={matters.data && !withProject.length ? 'None of your open matters has a Vault project yet.' : 'Files go into the matter\'s Vault project.'}>
              <Select id="file-matter" value={matterId} onChange={(e) => setMatterId(e.target.value)} required>
                <option value="">Choose a matter…</option>
                {withProject.map((m) => <option key={m.id} value={m.id}>{m.matterNumber ? `${m.matterNumber} · ` : ''}{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
              </Select>
            </Field>
          ) : (
            <Field label="Vault project" htmlFor="file-project">
              <Select id="file-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} required>
                <option value="">Choose a project…</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={includeAttachments} onCheckedChange={(v) => setIncludeAttachments(v === true)} aria-label="Include attachments" />
            Include attachments ({attachments})
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={file.isPending} disabled={target === 'matter' ? !matterId : !projectId}><Archive className="h-4 w-4" /> File thread</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SummaryPanel({ s }: { s: AddinEmailSummaryDTO }) {
  return (
    <div className="rounded-md border border-border bg-surface-2 p-3 text-sm">
      <p className="mb-1 flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-fg-muted"><Sparkles className="h-3.5 w-3.5" aria-hidden /> Summary <span className="normal-case tracking-normal text-fg-subtle">· AI-generated, check the thread</span></p>
      <p className="leading-relaxed">{s.summary}</p>
      {s.keyPoints.length > 0 && (<><p className="mt-2 text-xs font-medium text-fg-muted">Key points</p><ul className="ml-4 list-disc">{s.keyPoints.map((k, i) => <li key={i}>{k}</li>)}</ul></>)}
      {s.actionItems.length > 0 && (<><p className="mt-2 text-xs font-medium text-fg-muted">Action items</p><ul className="ml-4 list-disc">{s.actionItems.map((k, i) => <li key={i}>{k}</li>)}</ul></>)}
      {s.needsJudgment && (
        <p className="mt-2 rounded bg-caution-soft px-2 py-1.5 text-xs text-caution">
          Needs your judgement{s.judgmentReasons.length ? `: ${s.judgmentReasons.join('; ')}` : ''}
        </p>
      )}
    </div>
  );
}

function ThreadView({ connection, threadId }: { connection: MailboxConnectionDTO; threadId: string }) {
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
        <h4 className="min-w-0 font-display text-base leading-snug">{t.subject}</h4>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" loading={summary.isPending} onClick={() => summary.mutate()}><Sparkles className="h-3.5 w-3.5" /> Summarise</Button>
          <Button size="sm" onClick={() => setFiling(true)}><Archive className="h-3.5 w-3.5" /> File to matter</Button>
        </div>
      </div>
      {t.filings.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {t.filings.slice(0, 3).map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-2 text-fg-muted">
              <Badge tone={f.status === 'filed' ? 'positive' : f.status === 'queued' ? 'neutral' : 'negative'}>{f.status === 'queued' ? 'Filing…' : f.status}</Badge>
              <span>{f.matter ? `Matter ${f.matter.name}` : f.project?.name}{f.status === 'filed' ? ` · ${f.fileIds.length} file${f.fileIds.length === 1 ? '' : 's'}` : ''} · {fmt(f.createdAt)}{f.filedBy ? ` by ${f.filedBy.name}` : ''}</span>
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
            {(m.to.length > 0 || m.cc.length > 0) && <p className="truncate text-xs text-fg-subtle">To {m.to.join(', ')}{m.cc.length ? ` · Cc ${m.cc.join(', ')}` : ''}</p>}
            <p className="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed">{m.body || <span className="text-fg-subtle">(no text)</span>}</p>
            {m.attachments.length > 0 && (
              <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
                <Paperclip className="h-3 w-3" aria-hidden /> {m.attachments.map((a) => a.name).join(', ')}
              </p>
            )}
          </li>
        ))}
      </ol>
      <FileDialog open={filing} onOpenChange={setFiling} connection={connection} thread={t} />
    </div>
  );
}

function MailboxBrowser({ connection }: { connection: MailboxConnectionDTO }) {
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
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setSelected(null); setSearch(q.trim()); }}>
          <Input aria-label="Search mail" placeholder={connection.provider === 'gmail' ? 'Search (Gmail syntax works)' : 'Search mail'} value={q} onChange={(e) => setQ(e.target.value)} className="h-8 text-sm" />
          <Button type="submit" size="sm" variant="outline" aria-label="Search"><Search className="h-3.5 w-3.5" /></Button>
        </form>
        {threads.isLoading && <Skeleton className="h-48 rounded-md" />}
        {threads.isError && <p className="text-sm text-negative">{errorMessage(threads.error)}</p>}
        {threads.data && list.length === 0 && <p className="py-4 text-center text-sm text-fg-muted">No threads{search ? ' match' : ''}.</p>}
        <ul className="flex max-h-[520px] flex-col overflow-y-auto rounded-md border border-border">
          {list.map((t) => (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => setSelected(t.id)}
                aria-current={selected === t.id}
                className={cn('flex w-full flex-col gap-0.5 border-b border-border px-3 py-2 text-left last:border-b-0 hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent', selected === t.id && 'bg-surface-2')}
              >
                <span className="flex items-center justify-between gap-2 text-xs text-fg-muted">
                  <span className="truncate">{t.from}</span>
                  <span className="shrink-0">{fmt(t.date)}</span>
                </span>
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <span className="truncate">{t.subject}</span>
                  {t.messageCount > 1 && <span className="shrink-0 text-xs font-normal text-fg-subtle">{t.messageCount}</span>}
                  {t.hasAttachments && <Paperclip className="h-3 w-3 shrink-0 text-fg-subtle" aria-label="Has attachments" />}
                  {t.filed && <Badge tone="positive" className="shrink-0">Filed</Badge>}
                </span>
                <span className="truncate text-xs text-fg-subtle">{t.snippet}</span>
              </button>
            </li>
          ))}
        </ul>
        {threads.hasNextPage && <Button size="sm" variant="ghost" loading={threads.isFetchingNextPage} onClick={() => threads.fetchNextPage()}>Load more</Button>}
      </div>
      <div className="min-w-0">
        {selected ? <ThreadView connection={connection} threadId={selected} /> : (
          <EmptyState icon={<Inbox className="h-7 w-7" />} title="Pick a thread" description="Read it, get an AI summary, or file it to a matter. Nothing is copied into Edura until you file it." />
        )}
      </div>
    </div>
  );
}

export function MailboxesSection() {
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
    if (ok === 'connected') toast.success('Mailbox connected');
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
    onSuccess: () => { toast.success('Mailbox disconnected. Filed email stays in Vault.'); setOpenId(null); qc.invalidateQueries({ queryKey: ['mail'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const push = useMutation({
    mutationFn: (a: { id: string; enabled: boolean }) => api.put<MailboxConnectionDTO>(`/mail/connections/${a.id}/push`, { enabled: a.enabled }),
    onSuccess: (r) => { toast.success(r.push.enabled ? 'New-mail notifications on' : 'New-mail notifications off'); qc.invalidateQueries({ queryKey: ['mail', 'connections'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const pushAvailable = (p: MailProviderName) => providers.data?.find((x) => x.provider === p)?.pushAvailable ?? false;
  const open = connections.data?.find((c) => c.id === openId && c.status === 'active');

  return (
    <section>
      <SectionHeading
        title="Mailboxes"
        description="Connect your own Gmail or Outlook mailbox (read-only) to read threads, summarise them and file them to matters. Only you can see your mailbox; tokens are encrypted."
      />
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <div className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="font-display text-lg leading-tight">Connected mailboxes</h3>
          </div>
          <div className="flex flex-wrap gap-2">
            {providers.data?.map((p) => (
              <Button key={p.provider} size="sm" variant="outline" disabled={!p.configured} loading={connect.isPending && connect.variables === p.provider}
                title={p.configured ? undefined : 'Not configured on this server'} onClick={() => connect.mutate(p.provider)}>
                <Plus className="h-4 w-4" /> {p.label}{!p.configured && ' (not configured)'}
              </Button>
            ))}
          </div>
        </div>
        <div className="border-t border-border px-4 py-3">
          {connections.isLoading && <Skeleton className="h-12 rounded-md" />}
          {connections.isError && <p className="text-sm text-negative">{errorMessage(connections.error)}</p>}
          {connections.data?.length === 0 && <p className="text-sm text-fg-muted">No mailboxes connected.</p>}
          <ul className="flex flex-col gap-2">
            {connections.data?.map((c) => (
              <li key={c.id} className={cn('flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2', c.id === openId ? 'border-accent' : 'border-border')}>
                <button type="button" className="min-w-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => setOpenId(c.id)} disabled={c.status !== 'active'}>
                  <span className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{MAIL_PROVIDER_LABELS[c.provider]}</span>
                    <span className="truncate text-fg-muted">{c.accountEmail}</span>
                    <Badge tone={tone(c.status)}>{c.status}</Badge>
                    {c.push.newMessages > 0 && <Badge tone="accent">{c.push.newMessages} new</Badge>}
                  </span>
                  <span className="block text-xs text-fg-muted">
                    {c.filings} filed{c.error ? ` · ${c.error}` : ''}{c.push.error ? ` · Notifications: ${c.push.error}` : ''}
                  </span>
                </button>
                <div className="flex flex-wrap items-center gap-3">
                  {c.status === 'active' && (
                    <label className={cn('flex items-center gap-2 text-xs', !pushAvailable(c.provider) && 'opacity-55')} title={pushAvailable(c.provider) ? 'Count new inbox mail as it arrives' : 'Not available on this server'}>
                      <Bell className="h-3.5 w-3.5" aria-hidden />
                      <Switch checked={c.push.enabled} disabled={!pushAvailable(c.provider) || push.isPending} onCheckedChange={(v) => push.mutate({ id: c.id, enabled: v })} aria-label="New-mail notifications" />
                    </label>
                  )}
                  {c.status !== 'active' && <Button size="sm" variant="outline" onClick={() => connect.mutate(c.provider)}>Reconnect</Button>}
                  <Button size="sm" variant="ghost" onClick={() => { if (confirm('Disconnect this mailbox? Email already filed stays in Vault.')) disconnect.mutate(c.id); }}><Unplug className="h-4 w-4" /> Disconnect</Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
        {open && <MailboxBrowser key={open.id} connection={open} />}
        {connections.data && connections.data.length > 0 && !open && (
          <div className="flex items-center justify-center gap-2 border-t border-border px-4 py-6 text-sm text-fg-muted"><Spinner className="h-4 w-4" /> Choose an active mailbox to browse.</div>
        )}
      </Card>
    </section>
  );
}

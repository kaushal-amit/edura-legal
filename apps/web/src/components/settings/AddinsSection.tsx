'use client';
/** Settings → Office add-ins: install links, pairing codes, and connected add-in sessions. */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Copy, Download, ExternalLink, KeyRound, Mail, MonitorSmartphone, FileText, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Card, EmptyState, Skeleton } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';

interface AddinCode { code: string; expiresAt: string }
interface AddinSession { id: string; createdAt: string; expiresAt: string; ip: string | null; userAgent: string | null; current: boolean }

/** A readable client name from the user agent the add-in sent when it paired. */
function clientName(ua: string | null): string {
  if (!ua) return 'Office add-in';
  const os = /Windows/i.test(ua) ? 'Windows' : /Mac OS X|Macintosh/i.test(ua) ? 'Mac' : /iPhone|iPad/i.test(ua) ? 'iOS' : /Android/i.test(ua) ? 'Android' : null;
  const where = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /Firefox\//.test(ua) ? 'Firefox' : 'Office';
  return `${where === 'Office' ? 'Office' : `Office or ${where}`}${os ? ` on ${os}` : ''}`;
}

function useCountdown(until: string | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  if (!until) return null;
  const left = Math.max(0, new Date(until).getTime() - now);
  if (left === 0) return 'expired';
  const m = Math.floor(left / 60_000); const s = Math.floor((left % 60_000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const fmt = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function AddinsSection() {
  const me = useMe();
  const qc = useQueryClient();
  const [code, setCode] = useState<AddinCode | null>(null);
  const [copied, setCopied] = useState(false);
  const countdown = useCountdown(code?.expiresAt ?? null);
  const guest = me.data?.role === 'guest';

  const sessions = useQuery({
    queryKey: ['addin-sessions'],
    queryFn: () => api.get<AddinSession[]>('/auth/addin/sessions'),
    enabled: !!me.data && !guest,
  });

  const generate = useMutation({
    mutationFn: () => api.post<AddinCode>('/auth/addin/code'),
    onSuccess: (c) => { setCode(c); setCopied(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/auth/addin/sessions/${id}`),
    onSuccess: () => { toast.success('Add-in session revoked.'); void qc.invalidateQueries({ queryKey: ['addin-sessions'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  async function copy() {
    if (!code) return;
    try { await navigator.clipboard.writeText(code.code); setCopied(true); } catch { toast.error('Copy is blocked; select the code instead.'); }
  }

  if (me.isLoading) return <Skeleton className="h-40" />;
  if (guest) {
    return (
      <section>
        <SectionHeading title="Office add-ins" />
        <Card className="p-4 text-sm text-fg-muted">External collaborators cannot connect the Word and Outlook add-ins.</Card>
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <section>
        <SectionHeading
          title="Office add-ins"
          description="Use Edura inside Microsoft Word and Outlook: ask about the open document, get edit suggestions as tracked changes, review against a playbook, summarise email, draft replies grounded in the Vault, and file documents and messages."
        />
        <div className="grid gap-3 md:grid-cols-2">
          {([
            { host: 'word', name: 'Word', icon: FileText, text: 'Task pane for documents (Word on Windows, Mac and the web).' },
            { host: 'outlook', name: 'Outlook', icon: Mail, text: 'Task pane for messages you are reading (new Outlook, classic Outlook and Outlook on the web).' },
          ] as const).map((h) => (
            <Card key={h.host} className="flex flex-col gap-3 p-4">
              <div className="flex items-center gap-2">
                <h.icon className="h-4 w-4 text-accent" aria-hidden />
                <h3 className="text-sm font-medium">{h.name}</h3>
              </div>
              <p className="text-[13px] leading-relaxed text-fg-muted">{h.text}</p>
              <div className="mt-auto flex flex-wrap gap-2">
                <a href={`/addin/manifest/${h.host}.xml?download=1`} download className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius)] border border-border bg-surface-2 px-2.5 text-xs font-medium hover:bg-surface-3">
                  <Download className="h-3.5 w-3.5" />Manifest
                </a>
                <a href={`/addin/${h.host}?harness=1`} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius)] px-2.5 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg">
                  <ExternalLink className="h-3.5 w-3.5" />Try in the browser
                </a>
              </div>
            </Card>
          ))}
        </div>
        <ol className="mt-4 list-decimal space-y-1 pl-5 text-[13px] leading-relaxed text-fg-muted">
          <li>Your administrator deploys the manifest in the Microsoft 365 admin centre (Integrated apps), or you sideload it: in Word, Home → Add-ins → More add-ins → My add-ins → Upload my add-in; in Outlook, Get add-ins → My add-ins → Add a custom add-in.</li>
          <li>Open the Edura pane and choose <strong>Connect to Edura</strong>. If the sign-in window cannot open, generate a pairing code below and paste it into the pane.</li>
        </ol>
      </section>

      <section>
        <SectionHeading title="Pairing code" description="A one-time code to connect an add-in without signing in inside Office. It works once and expires after 10 minutes." />
        <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
          {code && countdown !== 'expired' ? (
            <>
              <code className="rounded-md border border-border bg-surface-2 px-4 py-2 text-center font-mono text-2xl tracking-[0.3em]" aria-label="Pairing code">{code.code}</code>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => void copy()}>{copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? 'Copied' : 'Copy'}</Button>
                <span className="text-xs tabular-nums text-fg-muted" aria-live="polite">Expires in {countdown}</span>
              </div>
            </>
          ) : (
            <p className="text-[13px] text-fg-muted">{code ? 'That code expired.' : 'No code generated.'}</p>
          )}
          <Button className="sm:ml-auto" size="sm" onClick={() => generate.mutate()} loading={generate.isPending}>
            <KeyRound className="h-3.5 w-3.5" />{code ? 'New code' : 'Generate pairing code'}
          </Button>
        </Card>
      </section>

      <section>
        <SectionHeading title="Connected add-ins" description="Each connected Word or Outlook installation has its own session, valid for 30 days. Revoke one to sign it out." />
        {sessions.isLoading && <Skeleton className="h-20" />}
        {sessions.data && sessions.data.length === 0 && (
          <Card><EmptyState icon={<MonitorSmartphone className="h-5 w-5" />} title="No add-ins connected" description="Connected Word and Outlook add-ins appear here." /></Card>
        )}
        {sessions.data && sessions.data.length > 0 && (
          <Card>
            <ul className="divide-y divide-border">
              {sessions.data.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <MonitorSmartphone className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 text-sm">{clientName(s.userAgent)}{s.current && <Badge tone="accent">This session</Badge>}</p>
                    <p className="text-xs text-fg-muted">Connected {fmt(s.createdAt)} · expires {fmt(s.expiresAt)}{s.ip ? ` · ${s.ip}` : ''}</p>
                  </div>
                  <Button
                    variant="ghost" size="sm"
                    onClick={() => { if (window.confirm('Revoke this add-in session? It will need to connect again.')) revoke.mutate(s.id); }}
                    loading={revoke.isPending && revoke.variables === s.id}
                    aria-label={`Revoke ${clientName(s.userAgent)} connected ${fmt(s.createdAt)}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />Revoke
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        )}
        {sessions.error && <p className="text-sm text-negative">{errorMessage(sessions.error)}</p>}
      </section>
    </div>
  );
}

'use client';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { IntakeRequestStatus, PublicIntakeRequestDTO } from '@edura/shared';
import { Badge, Button, Card, Field, Skeleton, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { fmtDateTime } from './format';

/** Requester wording for each status. */
const REQUESTER_STATUS: Record<IntakeRequestStatus, { label: string; tone: 'neutral' | 'accent' | 'positive' | 'caution' }> = {
  new: { label: 'Received', tone: 'accent' },
  triage: { label: 'Being reviewed', tone: 'caution' },
  waiting_on_requester: { label: 'Waiting for your reply', tone: 'caution' },
  in_progress: { label: 'In progress', tone: 'accent' },
  in_review: { label: 'Under review', tone: 'caution' },
  resolved: { label: 'Resolved', tone: 'positive' },
  closed: { label: 'Closed', tone: 'neutral' },
};

/** The requester's view of one request, reached by the private link. */
export function PortalStatus({ token }: { token: string }) {
  const qc = useQueryClient();
  const key = ['intake-status', token];
  const q = useQuery<PublicIntakeRequestDTO, ApiError>({
    queryKey: key,
    queryFn: () => api.get<PublicIntakeRequestDTO>(`/intake/public/requests/${encodeURIComponent(token)}`),
    retry: false,
    refetchInterval: 60_000,
    refetchOnWindowFocus: false,
  });
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  if (q.isLoading) return <div className="space-y-3" aria-busy="true"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-48 w-full" /></div>;
  if (q.isError || !q.data) {
    return (
      <div className="py-12 text-center">
        <h1 className="font-display text-2xl">We could not find this request</h1>
        <p className="mt-2 text-sm text-fg-muted">Check that you opened the full link you were given.</p>
      </div>
    );
  }
  const r = q.data;
  const status = REQUESTER_STATUS[r.status];

  const reply = async () => {
    const text = body.trim();
    if (!text) return;
    setBusy(true);
    try {
      const next = await api.post<PublicIntakeRequestDTO>(`/intake/public/requests/${encodeURIComponent(token)}/messages`, { body: text });
      qc.setQueryData(key, next);
      setBody('');
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Your reply could not be sent');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="status-heading" className="space-y-6">
      <div>
        <div className="font-mono text-xs text-fg-subtle">{r.reference}</div>
        <h1 id="status-heading" className="mt-1 font-display text-[28px] leading-tight">{r.title}</h1>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          <Badge tone={status.tone}>{status.label}</Badge>
          {r.typeName && <span>{r.typeName}</span>}
          <span>· Sent {fmtDateTime(r.createdAt)}</span>
        </div>
      </div>

      {r.resolution && (
        <Card className="border-positive/40 p-5">
          <h2 className="mb-2 text-sm font-medium">Answer from Legal</h2>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{r.resolution}</p>
          {r.resolvedAt && <p className="mt-2 text-xs text-fg-subtle">Resolved {fmtDateTime(r.resolvedAt)}</p>}
        </Card>
      )}

      {r.attachments.length > 0 && (
        <Card className="p-5">
          <h2 className="mb-2 text-sm font-medium">Your files</h2>
          <ul className="space-y-1 text-sm">
            {r.attachments.map((a, i) => <li key={`${a.name}-${i}`} className="flex justify-between gap-3"><span className="truncate">{a.name}</span><span className="text-fg-subtle">{formatBytes(a.sizeBytes)}</span></li>)}
          </ul>
        </Card>
      )}

      <section aria-labelledby="thread-heading" className="space-y-3">
        <h2 id="thread-heading" className="text-sm font-medium text-fg-muted">Messages</h2>
        {r.messages.length === 0 && <p className="text-sm text-fg-muted">No messages yet. Legal will reply here.</p>}
        <ol className="space-y-3" aria-live="polite">
          {r.messages.map((m) => (
            <li key={m.id} className="rounded-lg border border-border bg-surface p-3.5">
              <div className="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">
                <span className="font-medium text-fg">{m.authorName}</span>
                <span className="ml-auto">{fmtDateTime(m.createdAt)}</span>
              </div>
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {r.canReply ? (
        <form className="space-y-3 rounded-lg border border-border bg-surface p-4" onSubmit={(e) => { e.preventDefault(); void reply(); }}>
          <Field label="Reply to Legal" htmlFor="status-reply" hint={r.status === 'waiting_on_requester' ? 'Legal is waiting for this answer.' : undefined}>
            <Textarea id="status-reply" rows={3} value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" loading={busy} disabled={!body.trim()}>Send reply</Button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-fg-muted">This request is closed. Submit a new request if you need more help.</p>
      )}
    </section>
  );
}

'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { IntakeRequestStatus, PublicIntakeRequestDTO } from '@edura/shared';
import { Avatar, Button, Card, EmptyState, Field, Skeleton, StatusDot, Textarea } from '@/components/ui';
import { SearchX } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { fmtDateTime } from './format';

/** Requester wording for each status. */
const REQUESTER_STATUS: Record<IntakeRequestStatus, { tone: 'neutral' | 'accent' | 'positive' | 'caution' }> = {
  new: { tone: 'accent' },
  triage: { tone: 'caution' },
  waiting_on_requester: { tone: 'caution' },
  in_progress: { tone: 'accent' },
  in_review: { tone: 'caution' },
  resolved: { tone: 'positive' },
  closed: { tone: 'neutral' },
};

/** The requester's view of one request, reached by the private link. */
export function PortalStatus({ token }: { token: string }) {
  const t = useTranslations('intake.portalStatus');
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
      <EmptyState icon={<SearchX />} title={t('notFound')} description={t('notFoundDesc')} />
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
      toast.error(e instanceof ApiError ? e.message : t('replyFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="status-heading" className="space-y-6">
      <div>
        <div className="font-mono text-xs text-fg-subtle">{r.reference}</div>
        <h1 id="status-heading" className="mt-1 font-display text-3xl">{r.title}</h1>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          <StatusDot tone={status.tone} label={t('status.' + r.status)} className="text-ui" />
          {r.typeName && <span>{r.typeName}</span>}
          <span>· {t('sent', { when: fmtDateTime(r.createdAt) })}</span>
        </div>
      </div>

      {r.resolution && (
        <Card className="border-positive/30 bg-positive-soft/40 p-5">
          <h2 className="mb-2 font-display text-base">{t('answer')}</h2>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{r.resolution}</p>
          {r.resolvedAt && <p className="mt-2 text-xs text-fg-subtle">{t('resolved', { when: fmtDateTime(r.resolvedAt) })}</p>}
        </Card>
      )}

      {r.attachments.length > 0 && (
        <Card className="p-5">
          <h2 className="mb-2 font-display text-base">{t('yourFiles')}</h2>
          <ul className="space-y-1 text-sm">
            {r.attachments.map((a, i) => <li key={`${a.name}-${i}`} className="flex justify-between gap-3"><span className="truncate">{a.name}</span><span className="text-fg-subtle">{formatBytes(a.sizeBytes)}</span></li>)}
          </ul>
        </Card>
      )}

      <section aria-labelledby="thread-heading" className="space-y-3">
        <h2 id="thread-heading" className="eyebrow">{t('messages')}</h2>
        {r.messages.length === 0 && <p className="text-ui text-fg-muted">{t("noMessages")}</p>}
        <ol className="space-y-3" aria-live="polite">
          {r.messages.map((m) => (
            <li key={m.id} className="flex gap-3">
              <Avatar name={m.authorName} size="sm" className="mt-0.5" />
              <div className="min-w-0 flex-1 rounded-lg border border-border bg-surface p-3.5">
                <div className="mb-1 flex flex-wrap items-center gap-x-2 text-xs text-fg-subtle">
                  <span className="font-medium text-fg">{m.authorName}</span>
                  <span className="ml-auto tabular-nums">{fmtDateTime(m.createdAt)}</span>
                </div>
                <p className="whitespace-pre-wrap break-words text-ui leading-relaxed">{m.body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {r.canReply ? (
        <form method="post" className="space-y-3 rounded-lg border border-border bg-surface p-4 shadow-card" onSubmit={(e) => { e.preventDefault(); void reply(); }}>
          <Field label={t('replyToLegal')} htmlFor="status-reply" hint={r.status === 'waiting_on_requester' ? t('waitingHint') : undefined}>
            <Textarea id="status-reply" rows={3} value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} />
          </Field>
          <div className="flex justify-end">
            <Button type="submit" loading={busy} disabled={!body.trim()}>{t('sendReply')}</Button>
          </div>
        </form>
      ) : (
        <p className="text-sm text-fg-muted">{t('closedNote')}</p>
      )}
    </section>
  );
}

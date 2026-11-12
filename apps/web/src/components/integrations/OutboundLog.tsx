'use client';
// Phase 4 — Integrations: outbound message log (email + Slack). With the log transport this is where mail "goes". Owned by agent X.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ScrollText } from 'lucide-react';
import type { ChannelName, ChannelOutboundDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Card, EmptyState, Select, Skeleton } from '@/components/ui';

const tone = (s: ChannelOutboundDTO['status']) => (s === 'sent' ? 'positive' : s === 'failed' ? 'negative' : s === 'queued' ? 'caution' : 'neutral') as 'positive' | 'negative' | 'caution' | 'neutral';

export function OutboundLog() {
  const t = useTranslations('integrationsL.outbound');
  const [channel, setChannel] = useState<ChannelName | ''>('');
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['channels', 'outbound', channel],
    queryFn: () => api.get<ChannelOutboundDTO[]>(`/channels/outbound?limit=100${channel ? `&channel=${channel}` : ''}`),
    refetchInterval: 15_000,
  });
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="flex items-center gap-2">
          <ScrollText className="h-4 w-4 text-fg-muted" aria-hidden />
          <h3 className="text-sm font-semibold">{t('title')}</h3>
        </div>
        <Select aria-label={t('channel')} value={channel} onChange={(e) => setChannel(e.target.value as ChannelName | '')} className="h-8 w-auto text-xs">
          <option value="">{t('allChannels')}</option>
          <option value="email">Email</option>
          <option value="slack">Slack</option>
        </Select>
      </div>
      {q.isLoading && <div className="p-4"><Skeleton className="h-24 rounded-md" /></div>}
      {q.isError && <p className="p-4 text-sm text-negative">{errorMessage(q.error)}</p>}
      {q.data?.length === 0 && <EmptyState compact icon={<ScrollText className="h-7 w-7" />} title={t('emptyTitle')} description={t('emptyDescription')} />}
      <ul className="divide-y divide-border">
        {q.data?.map((m) => (
          <li key={m.id}>
            <button type="button" onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id}
              className="flex w-full flex-col gap-1 px-4 py-2.5 text-left hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:flex-row sm:items-center sm:justify-between">
              <span className="min-w-0">
                <span className="block truncate text-sm">{m.subject || m.body.slice(0, 80)}</span>
                <span className="block truncate text-xs text-fg-muted">{m.channel} · {t('toRecipient', { to: m.to })}{m.about ? ` · ${m.about}` : ''}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <Badge variant="dot" tone={tone(m.status)}>{m.status}</Badge>
                <time className="text-xs text-fg-muted" dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
              </span>
            </button>
            {open === m.id && (
              <div className="bg-surface-2 px-4 py-3">
                {m.error && <p className="mb-2 text-xs text-negative">{m.error}</p>}
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-xs leading-relaxed">{m.body}</pre>
                {m.threadKey && <p className="mt-2 font-mono text-2xs text-fg-muted">{t('thread', { key: m.threadKey })}</p>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

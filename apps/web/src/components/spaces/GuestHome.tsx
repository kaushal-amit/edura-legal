'use client';
// Phase 14 — F1: the guest home. A client guest landed on a bare list of Spaces with no welcome and no sign of what
// they needed to do. This shows the firm's note, what waits for their approval (approve / decline right here), what
// is shared with them, and recent activity across their Spaces.
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, Inbox, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { GuestHomeDTO, GuestHomeItemDTO } from '@edura/shared';
import { Badge, Button, Card, ErrorState, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { timeAgo } from '@/components/watch/shared';
import { RESOURCE_ICONS } from './ShareResourceDialog';
import { ACTION_TEXT } from './SpaceTabs';

export const guestHomeQuery = () => ({ queryKey: ['spaces', 'home'] as const, queryFn: () => api.get<GuestHomeDTO>('/spaces/home') });

export function GuestHome() {
  const t = useTranslations('quickwinsP14.guestHome');
  const ts = useTranslations('spaces');
  const tt = useTranslations('spaces.tabs');
  const qc = useQueryClient();
  const home = useQuery(guestHomeQuery());
  const decide = useMutation({
    mutationFn: (v: { item: GuestHomeItemDTO; op: 'approve' | 'reject' }) => api.post(`/spaces/${v.item.spaceId}/resources/${v.item.spaceResourceId}/${v.op}`, {}),
    onSuccess: (_d, v) => {
      toast.success(v.op === 'approve' ? t('approved', { title: v.item.title }) : t('declined', { title: v.item.title }));
      void qc.invalidateQueries({ queryKey: ['spaces'] });
      void qc.invalidateQueries({ queryKey: ['space', v.item.spaceId] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (home.isLoading) return <div className="mb-6 grid gap-3 lg:grid-cols-2"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;
  if (home.isError) return <ErrorState description={errorMessage(home.error)} onRetry={() => void home.refetch()} />;
  const h = home.data;
  if (!h || !h.spaces.length) return null;
  const notes = h.spaces.filter((s) => s.description.trim());

  return (
    <section aria-label={t('title')} className="mb-8 space-y-4" data-testid="guest-home">
      <div>
        <h2 className="font-display text-xl text-fg">{t('welcome', { firm: h.firm })}</h2>
        <p className="mt-0.5 text-ui text-fg-muted">{t('intro')}</p>
        {notes.map((s) => (
          <p key={s.id} className="mt-2 border-l-2 border-border-strong pl-3 text-ui text-fg-muted">
            <span className="text-fg">{s.hosts.length ? t('noteFrom', { names: s.hosts.slice(0, 3).join(', '), space: s.name }) : s.name}</span>{' '}
            &ldquo;{s.description}&rdquo;
          </p>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-ui font-medium text-fg">{t('awaiting')}</h3>
            {h.awaiting.length > 0 && <Badge tone="caution">{h.awaiting.length}</Badge>}
          </div>
          {h.awaiting.length === 0 ? (
            <p className="flex items-center gap-2 text-ui text-fg-subtle"><Inbox className="h-4 w-4" />{t('nothingAwaiting')}</p>
          ) : (
            <ul className="divide-y divide-border">
              {h.awaiting.map((item) => {
                const Icon = RESOURCE_ICONS[item.resourceType];
                const busy = decide.isPending && decide.variables?.item.spaceResourceId === item.spaceResourceId;
                return (
                  <li key={item.spaceResourceId} className="flex flex-wrap items-center gap-2 py-2.5">
                    <Icon className="h-4 w-4 shrink-0 text-fg-subtle" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-ui font-medium text-fg">{item.title}</div>
                      <div className="text-2xs text-fg-subtle">
                        {ts(`resourceType.${item.resourceType}`)} · <Link href={`/spaces/${item.spaceId}`} className="hover:underline">{item.spaceName}</Link>
                        {item.requestedBy ? ` · ${t('sharedBy', { name: item.requestedBy })}` : ''}
                      </div>
                      {item.reconfirm && <div className="text-2xs text-caution">{tt('reconfirmNote')}</div>}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button size="sm" loading={busy && decide.variables?.op === 'approve'} disabled={busy} onClick={() => decide.mutate({ item, op: 'approve' })}>
                        <Check className="h-3.5 w-3.5" />{t('approve')}
                      </Button>
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide.mutate({ item, op: 'reject' })}>
                        <X className="h-3.5 w-3.5" />{t('decline')}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card className="p-4">
          <h3 className="mb-2 text-ui font-medium text-fg">{t('shared')}</h3>
          {h.shared.length === 0 ? (
            <p className="text-ui text-fg-subtle">{t('nothingShared')}</p>
          ) : (
            <ul className="divide-y divide-border">
              {h.shared.slice(0, 8).map((item) => {
                const Icon = RESOURCE_ICONS[item.resourceType];
                return (
                  <li key={item.spaceResourceId} className="flex items-center gap-2 py-2">
                    <Icon className="h-4 w-4 shrink-0 text-fg-subtle" />
                    <div className="min-w-0 flex-1">
                      {item.link
                        ? <Link href={item.link} className="block truncate text-ui font-medium text-fg hover:underline">{item.title}</Link>
                        : <span className="block truncate text-ui font-medium text-fg">{item.title}</span>}
                      <div className="text-2xs text-fg-subtle">{ts(`resourceType.${item.resourceType}`)} · {item.spaceName}</div>
                    </div>
                    {item.link && <Link href={item.link} aria-label={tt('openTitle', { title: item.title })} className="rounded p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-fg"><ExternalLink className="h-3.5 w-3.5" /></Link>}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      {h.activity.length > 0 && (
        <Card className="p-4">
          <h3 className="mb-2 text-ui font-medium text-fg">{t('activity')}</h3>
          <ol className="space-y-1.5">
            {h.activity.slice(0, 8).map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 text-ui">
                <span className="w-20 shrink-0 text-xs tabular-nums text-fg-subtle">{timeAgo(e.createdAt)}</span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{e.who ?? tt('system')}</span>{' '}
                  <span className="text-fg-muted">{(ACTION_TEXT[e.action] ?? (() => e.action))(e.metadata, tt)}</span>
                  <span className="text-fg-subtle"> · {e.spaceName}</span>
                </span>
              </li>
            ))}
          </ol>
        </Card>
      )}
    </section>
  );
}

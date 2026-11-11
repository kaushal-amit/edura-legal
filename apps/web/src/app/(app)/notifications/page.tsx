'use client';
// Phase 7 — G4: notifications hub. Filter by kind of notification, mark all read, open the linked item.
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { AtSign, Bell, CheckCheck, CheckCircle2, Handshake, Play } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { NOTIFICATION_GROUPS, type HubNotificationDTO, type NotificationGroup, type NotificationHubDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState, PageHeader, Skeleton, Switch } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';

type Filter = NotificationGroup | 'all';

const ICONS: Record<Filter, typeof Bell> = { all: Bell, mentions: AtSign, approvals: CheckCircle2, runs: Play, sharing: Handshake };

function ago(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export default function NotificationsPage() {
  const tr = useTranslations('adminP7.hub');
  const router = useRouter();
  const qc = useQueryClient();
  const [filter, setFilter] = React.useState<Filter>('all');
  const [unreadOnly, setUnreadOnly] = React.useState(false);

  const list = useInfiniteQuery({
    queryKey: ['notification-hub', filter, unreadOnly],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '30' });
      if (filter !== 'all') p.set('group', filter);
      if (unreadOnly) p.set('unread', '1');
      if (pageParam) p.set('cursor', pageParam);
      return api.get<NotificationHubDTO>(`/notifications/hub?${p}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 60_000,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['notification-hub'] });
    qc.invalidateQueries({ queryKey: ['notifications'] }); // the bell
  };
  const markRead = useMutation({
    mutationFn: (id: string) => api.post(`/notifications/${id}/read`),
    onSuccess: refresh,
  });
  const markAll = useMutation({
    mutationFn: () => api.post<{ updated: number }>('/notifications/read-group', filter === 'all' ? {} : { group: filter }),
    onSuccess: (r) => { refresh(); toast.success(tr('markedRead', { count: r.updated })); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const first = list.data?.pages[0];
  const items = (list.data?.pages ?? []).flatMap((p) => p.items);
  const counts = first?.counts;
  const unreadInView = filter === 'all' ? counts?.all.unread ?? 0 : counts?.[filter].unread ?? 0;

  const open = (n: HubNotificationDTO) => {
    if (!n.readAt) markRead.mutate(n.id);
    if (n.link) router.push(n.link);
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={tr('title')}
        subtitle={tr('subtitle')}
        actions={<Button variant="outline" onClick={() => markAll.mutate()} loading={markAll.isPending} disabled={unreadInView === 0}><CheckCheck className="h-4 w-4" />{tr('markAll')}</Button>}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-5 sm:px-8">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="tablist" aria-label={tr('filters')} className="flex flex-wrap gap-1.5">
              {(['all', ...NOTIFICATION_GROUPS] as const).map((g) => {
                const Icon = ICONS[g];
                const c = counts?.[g];
                return (
                  <button
                    key={g} type="button" role="tab" aria-selected={filter === g} onClick={() => setFilter(g)}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors',
                      filter === g ? 'bg-surface-3 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />{tr(`groups.${g}`)}
                    {!!c?.unread && <Badge tone="accent">{c.unread}</Badge>}
                  </button>
                );
              })}
            </div>
            <label className="flex items-center gap-2 text-[13px] text-fg-muted">
              <Switch checked={unreadOnly} onCheckedChange={setUnreadOnly} aria-label={tr('unreadOnly')} />
              {tr('unreadOnly')}
            </label>
          </div>

          {list.isLoading ? (
            <div className="space-y-2">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>
          ) : list.isError ? (
            <p role="alert" className="text-sm text-negative">{errorMessage(list.error)}</p>
          ) : items.length === 0 ? (
            <EmptyState icon={<Bell className="h-8 w-8" />} title={unreadOnly ? tr('emptyUnread') : tr('empty')} description={tr('emptyHint')} />
          ) : (
            <Card className="divide-y divide-border overflow-hidden">
              {items.map((n) => (
                <button
                  key={n.id} type="button" onClick={() => open(n)} disabled={!n.link && !!n.readAt}
                  className={cn('flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2 disabled:cursor-default disabled:hover:bg-transparent', !n.readAt && 'bg-accent-soft/40')}
                >
                  <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : 'bg-accent')} aria-label={n.readAt ? undefined : tr('unread')} />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block text-sm', !n.readAt && 'font-medium')}>{n.title}</span>
                    {n.body && <span className="mt-0.5 line-clamp-2 block text-[13px] text-fg-muted">{n.body}</span>}
                    <span className="mt-1 flex flex-wrap items-center gap-1.5">
                      {n.groups.map((g) => <Badge key={g}>{tr(`groups.${g}`)}</Badge>)}
                      {n.link && <span className="text-[11px] text-accent">{tr('open')}</span>}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs text-fg-subtle">{ago(n.createdAt)}</span>
                </button>
              ))}
            </Card>
          )}
          {list.hasNextPage && (
            <div className="flex justify-center">
              <Button variant="outline" onClick={() => list.fetchNextPage()} loading={list.isFetchingNextPage}>{tr('loadMore')}</Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

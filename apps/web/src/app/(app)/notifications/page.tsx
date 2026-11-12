'use client';
// Phase 7 — G4: notifications hub. Filter by kind of notification, mark all read, open the linked item.
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { AtSign, Bell, CheckCheck, CheckCircle2, Handshake, Play } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { NOTIFICATION_GROUPS, type HubNotificationDTO, type NotificationGroup, type NotificationHubDTO } from '@edura/shared';
import { Badge, Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, Switch, Tabs, TabsList, TabsTrigger } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { appLocale, cn } from '@/lib/utils';

type Filter = NotificationGroup | 'all';

const ICONS: Record<Filter, typeof Bell> = { all: Bell, mentions: AtSign, approvals: CheckCircle2, runs: Play, sharing: Handshake };

/** Short relative time in the UI language ("5 min. ago", "3 h ago"); older than a week shows the date. */
function ago(iso: string, now: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return now;
  const rtf = new Intl.RelativeTimeFormat(appLocale(), { numeric: 'always', style: 'narrow' });
  if (s < 3600) return rtf.format(-Math.floor(s / 60), 'minute');
  if (s < 86_400) return rtf.format(-Math.floor(s / 3600), 'hour');
  if (s < 7 * 86_400) return rtf.format(-Math.floor(s / 86_400), 'day');
  return new Date(iso).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' });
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
    placeholderData: keepPreviousData, // switching filter keeps the old rows until the new ones arrive
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['notification-hub'] });
    qc.invalidateQueries({ queryKey: ['notifications'] }); // the bell
  };
  // The row turns read at once; a failed request rolls it back.
  const markRead = useMutation({
    mutationFn: (id: string) => api.post(`/notifications/${id}/read`),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: ['notification-hub'] });
      const prev = qc.getQueriesData<InfiniteData<NotificationHubDTO>>({ queryKey: ['notification-hub'] });
      const stamp = new Date().toISOString();
      qc.setQueriesData<InfiniteData<NotificationHubDTO>>({ queryKey: ['notification-hub'] }, (d) => d && {
        ...d, pages: d.pages.map((p) => ({ ...p, items: p.items.map((n) => (n.id === id && !n.readAt ? { ...n, readAt: stamp } : n)) })),
      });
      return { prev };
    },
    onError: (_e, _id, ctx) => { ctx?.prev.forEach(([key, data]) => qc.setQueryData(key, data)); },
    onSettled: refresh,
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
      <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
        <PageHeader
          title={tr('title')}
          subtitle={tr('subtitle')}
          bordered={false}
          actions={<Button variant="secondary" onClick={() => markAll.mutate()} loading={markAll.isPending} disabled={unreadInView === 0}>{!markAll.isPending && <CheckCheck className="h-4 w-4" />}{tr('markAll')}</Button>}
        >
          <TabsList aria-label={tr('filters')} className="gap-5 overflow-x-auto">
            {(['all', ...NOTIFICATION_GROUPS] as const).map((g) => {
              const Icon = ICONS[g];
              const c = counts?.[g];
              return (
                <TabsTrigger key={g} value={g} className="shrink-0">
                  <Icon className="mr-1.5 h-3.5 w-3.5" aria-hidden />{tr(`groups.${g}`)}
                  {!!c?.unread && <span className="ml-1.5 text-xs tabular-nums text-accent">{c.unread}</span>}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </PageHeader>
      </Tabs>
      <div className="px-4 py-6 sm:px-8">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-4">
          <div className="flex justify-end">
            <label className="flex items-center gap-2 text-ui text-fg-muted">
              <Switch checked={unreadOnly} onCheckedChange={setUnreadOnly} aria-label={tr('unreadOnly')} />
              {tr('unreadOnly')}
            </label>
          </div>

          {list.isPending ? (
            <div className="space-y-2">{[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>
          ) : list.isError ? (
            <ErrorState description={errorMessage(list.error)} onRetry={() => list.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState icon={<Bell />} title={unreadOnly ? tr('emptyUnread') : tr('empty')} description={tr('emptyHint')} />
          ) : (
            <Card className={cn('divide-y divide-border overflow-hidden transition-opacity', list.isPlaceholderData && 'opacity-60')}>
              {items.map((n) => (
                <button
                  key={n.id} type="button" onClick={() => open(n)} disabled={!n.link && !!n.readAt}
                  className={cn('flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors hover:bg-surface-2 focus:outline-none focus-visible:bg-surface-2 disabled:cursor-default disabled:hover:bg-transparent', !n.readAt && 'bg-accent-soft/40')}
                >
                  <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : 'bg-accent')} aria-label={n.readAt ? undefined : tr('unread')} />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block text-ui', n.readAt ? 'text-fg-muted' : 'font-medium text-fg')}>{n.title}</span>
                    {n.body && <span className="mt-0.5 line-clamp-2 block text-ui text-fg-muted">{n.body}</span>}
                    <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      {n.groups.map((g) => <Badge key={g} variant="outline">{tr(`groups.${g}`)}</Badge>)}
                      {n.link && <span className="text-xs text-accent">{tr('open')}</span>}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs tabular-nums text-fg-subtle">{ago(n.createdAt, tr('now'))}</span>
                </button>
              ))}
            </Card>
          )}
          {list.hasNextPage && (
            <div className="flex justify-center">
              <Button variant="secondary" onClick={() => list.fetchNextPage()} loading={list.isFetchingNextPage}>{tr('loadMore')}</Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

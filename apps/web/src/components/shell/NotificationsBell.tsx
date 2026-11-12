'use client';
// Phase 2 — owned by the Matters agent. Bell + unread count in the sidebar header; popover with live updates.
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck, Circle } from 'lucide-react';
import { toast } from 'sonner';
import type { NotificationDTO, NotificationListDTO } from '@edura/shared';
import { Button, Popover, PopoverContent, PopoverTrigger, Skeleton, Tooltip } from '@/components/ui';
import { api, streamEvents } from '@/lib/api';
import { cn } from '@/lib/utils';

const KEY = ['notifications'];

function ago(iso: string, justNow: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return justNow;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * One shared /notifications/stream (SSE) connection for every bell on the page (the mobile header and the sidebar
 * each render one): the first subscriber connects, the last one disconnects. Reconnects with backoff.
 */
const streamSubscribers = new Set<(n: NotificationDTO) => void>();
let streamStop: (() => void) | null = null;

function startSharedStream(): () => void {
  const ctrl = new AbortController();
  let delay = 3000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const connect = async () => {
    try {
      for await (const e of streamEvents('/notifications/stream', { method: 'GET', signal: ctrl.signal })) {
        delay = 3000;
        const ev = e as unknown as { type: string; notification?: NotificationDTO };
        // The first mounted bell handles each event, so toasts and refreshes happen once.
        if (ev.type === 'notification' && ev.notification) streamSubscribers.values().next().value?.(ev.notification);
      }
    } catch { /* network error or abort */ }
    if (!ctrl.signal.aborted) {
      timer = setTimeout(() => void connect(), delay);
      delay = Math.min(delay * 2, 60_000);
    }
  };
  void connect();
  return () => { ctrl.abort(); if (timer) clearTimeout(timer); };
}

function useNotificationStream(onEvent: (n: NotificationDTO) => void) {
  const cb = React.useRef(onEvent);
  cb.current = onEvent;
  React.useEffect(() => {
    const fn = (n: NotificationDTO) => cb.current(n);
    streamSubscribers.add(fn);
    if (!streamStop) streamStop = startSharedStream();
    return () => {
      streamSubscribers.delete(fn);
      if (streamSubscribers.size === 0 && streamStop) { streamStop(); streamStop = null; }
    };
  }, []);
}

export function NotificationsBell({ collapsed }: { collapsed?: boolean }) {
  const t = useTranslations('shell.notifications');
  const router = useRouter();
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const list = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<NotificationListDTO>('/notifications?limit=30'),
    refetchInterval: 60_000,
    staleTime: 10_000,
  });

  useNotificationStream((n) => {
    qc.invalidateQueries({ queryKey: KEY });
    // Live task / comment changes may affect the open matter views too.
    if (n.kind.startsWith('task.') || n.kind.startsWith('comment.')) qc.invalidateQueries({ queryKey: ['matter'] });
    toast(n.title, {
      description: n.body ? (n.body.length > 120 ? n.body.slice(0, 117) + '...' : n.body) : undefined,
      action: n.link ? { label: t('open'), onClick: () => router.push(n.link!) } : undefined,
    });
  });

  const markRead = useMutation({
    mutationFn: (id: string) => api.post<NotificationDTO>(`/notifications/${id}/read`),
    onMutate: (id) => {
      qc.setQueryData<NotificationListDTO>(KEY, (old) => old && ({
        unreadCount: Math.max(0, old.unreadCount - (old.items.some((x) => x.id === id && !x.readAt) ? 1 : 0)),
        items: old.items.map((x) => (x.id === id ? { ...x, readAt: x.readAt ?? new Date().toISOString() } : x)),
      }));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const readAll = useMutation({
    mutationFn: () => api.post('/notifications/read-all'),
    onMutate: () => {
      qc.setQueryData<NotificationListDTO>(KEY, (old) => old && ({ unreadCount: 0, items: old.items.map((x) => ({ ...x, readAt: x.readAt ?? new Date().toISOString() })) }));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });

  const unread = list.data?.unreadCount ?? 0;
  const items = list.data?.items ?? [];

  const openItem = (n: NotificationDTO) => {
    if (!n.readAt) markRead.mutate(n.id);
    setOpen(false);
    if (n.link) router.push(n.link);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content={unread ? t('unreadCount', { count: unread }) : t('title')} side={collapsed ? 'right' : 'bottom'} align="end">
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={unread ? t('titleUnread', { count: unread }) : t('title')} className="relative">
            <Bell className="h-4 w-4" />
            {unread > 0 && (
              <span className="absolute right-0.5 top-0.5 inline-flex min-w-[15px] items-center justify-center rounded-full bg-negative px-1 text-[10px] font-semibold leading-[15px] text-negative-fg ring-2 ring-bg">
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="w-[380px] max-w-[calc(100vw-24px)] p-0">
        <div className="flex items-center justify-between border-b border-border py-2 pl-4 pr-2">
          <span className="font-display text-base">{t('title')}</span>
          <Button variant="ghost" size="sm" onClick={() => readAll.mutate()} disabled={!unread}>
            <CheckCheck className="h-3.5 w-3.5" />{t('markAllRead')}
          </Button>
        </div>
        <div className="max-h-[420px] overflow-auto">
          {list.isLoading ? (
            <div className="space-y-2 p-3"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
          ) : list.isError ? (
            <p className="p-4 text-[13px] text-fg-muted">{t('loadError')}</p>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
              <span className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-fg-muted ring-1 ring-border"><Bell className="h-5 w-5" /></span>
              <p className="text-[13px] text-fg-muted">{t('caughtUp')}</p>
              <p className="text-[12px] text-fg-subtle">{t('emptyHint')}</p>
            </div>
          ) : (
            <ul role="list">
              {items.map((n) => (
                <li key={n.id} className="group relative border-b border-border last:border-b-0">
                  <button
                    type="button"
                    onClick={() => openItem(n)}
                    className={cn('flex w-full gap-2.5 px-4 py-3 pr-10 text-left transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none', !n.readAt && 'bg-accent-soft/40')}
                  >
                    <span className="mt-1.5 shrink-0">
                      <Circle className={cn('h-2 w-2', n.readAt ? 'text-transparent' : 'fill-accent text-accent')} aria-label={n.readAt ? undefined : t('unread')} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn('block text-[13px] leading-snug', !n.readAt && 'font-medium')}>{n.title}</span>
                      {n.body && <span className="mt-0.5 line-clamp-2 block text-[12px] text-fg-muted">{n.body}</span>}
                      <span className="mt-1 block text-[11px] text-fg-subtle">{ago(n.createdAt, t('justNow'))}</span>
                    </span>
                  </button>
                  {!n.readAt && (
                    <Tooltip content={t('markRead')}>
                      <button
                        type="button"
                        onClick={() => markRead.mutate(n.id)}
                        aria-label={t('markItemRead', { title: n.title })}
                        className="absolute right-2.5 top-3 rounded p-1 text-fg-subtle opacity-0 hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <CheckCheck className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="border-t border-border px-2 py-1.5">
          <Link href="/notifications" onClick={() => setOpen(false)} className="flex h-8 items-center justify-center rounded-md text-ui font-medium text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg">
            {t('viewAll')}
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}

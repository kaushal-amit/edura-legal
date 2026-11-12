'use client';
/**
 * Comment thread for any Phase 2 resource. Other modules import it:
 *   <CommentThread resourceType="finding" resourceId={finding.id} />
 * Access is checked server-side against the parent resource. `@email` mentions notify workspace members who can see it.
 */
import * as React from 'react';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageSquare, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { CommentDTO, CommentResourceType } from '@edura/shared';
import { Button, Skeleton, Textarea, Tooltip } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { isAdminRole, useMe } from '@/lib/hooks';
import { cn } from '@/lib/utils';

const MENTION_SPLIT = /(@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const IS_MENTION = /^@[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function timeLabel(iso: string, t: (key: string, values?: Record<string, number>) => string): string {
  const d = new Date(iso);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return t('justNow');
  if (diff < 3600) return t('minutesAgo', { n: Math.floor(diff / 60) });
  if (diff < 86_400) return t('hoursAgo', { n: Math.floor(diff / 3600) });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined });
}

function Body({ text }: { text: string }) {
  const parts = text.split(MENTION_SPLIT);
  return (
    <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-fg">
      {parts.map((p, i) => (IS_MENTION.test(p)
        ? <span key={i} className="rounded bg-accent-soft px-0.5 font-medium text-accent">{p}</span>
        : <React.Fragment key={i}>{p}</React.Fragment>))}
    </p>
  );
}

export function CommentThread({ resourceType, resourceId, className }: { resourceType: CommentResourceType; resourceId: string; className?: string }) {
  const t = useTranslations('comments');
  const qc = useQueryClient();
  const me = useMe();
  const key = ['comments', resourceType, resourceId];
  const [draft, setDraft] = React.useState('');
  const canWrite = me.data ? me.data.role !== 'viewer' : false;
  const admin = isAdminRole(me.data?.role);

  const comments = useQuery({
    queryKey: key,
    queryFn: () => api.get<CommentDTO[]>(`/comments?resourceType=${resourceType}&resourceId=${resourceId}`),
    refetchInterval: 30_000,
    enabled: !!resourceId,
  });

  const add = useMutation({
    mutationFn: (body: string) => api.post<CommentDTO>('/comments', { resourceType, resourceId, body }),
    onSuccess: (c) => {
      qc.setQueryData<CommentDTO[]>(key, (old) => [...(old ?? []), c]);
      setDraft('');
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : t('postError')),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/comments/${id}`),
    onSuccess: (_r, id) => qc.setQueryData<CommentDTO[]>(key, (old) => (old ?? []).filter((c) => c.id !== id)),
    onError: (e) => toast.error(e instanceof Error ? e.message : t('deleteError')),
  });

  const submit = () => {
    const body = draft.trim();
    if (body && !add.isPending) add.mutate(body);
  };

  const notFound = comments.error instanceof ApiError && comments.error.status === 404;

  return (
    <section aria-label={t('title')} className={cn('flex flex-col gap-3', className)}>
      <h3 className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-fg-subtle">
        <MessageSquare className="h-3.5 w-3.5" />{t('title')}{comments.data?.length ? ` · ${comments.data.length}` : ''}
      </h3>

      {comments.isLoading ? (
        <div className="space-y-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-4/5" /></div>
      ) : comments.isError ? (
        <p className="text-[13px] text-fg-muted">{notFound ? t('notAvailable') : t('loadError')}</p>
      ) : comments.data!.length === 0 ? (
        <p className="text-[13px] text-fg-subtle">{t('empty')}</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {comments.data!.map((c) => (
            <li key={c.id} className="group flex gap-2.5">
              <span aria-hidden className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[10px] font-semibold text-fg-muted">
                {(c.author.name || c.author.email).slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-[13px] font-medium">{c.author.name}</span>
                  <time dateTime={c.createdAt} title={new Date(c.createdAt).toLocaleString()} className="shrink-0 text-[11px] text-fg-subtle">{timeLabel(c.createdAt, t)}</time>
                  {(c.mine || admin) && (
                    <Tooltip content={t('delete')}>
                      <button
                        type="button"
                        onClick={() => remove.mutate(c.id)}
                        aria-label={t('delete')}
                        className="ml-auto rounded p-0.5 text-fg-subtle opacity-0 hover:text-negative focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                  )}
                </div>
                <Body text={c.body} />
              </div>
            </li>
          ))}
        </ol>
      )}

      {canWrite && !notFound && (
        <div className="flex flex-col gap-2">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
            }}
            placeholder={t('placeholder')}
            aria-label={t('newComment')}
            className="min-h-16 text-[13px]"
            maxLength={8000}
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-fg-subtle">{t('postHint')}</span>
            <Button size="sm" onClick={submit} loading={add.isPending} disabled={!draft.trim()}>{t('submit')}</Button>
          </div>
        </div>
      )}
    </section>
  );
}

export default CommentThread;

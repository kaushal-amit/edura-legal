'use client';
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, CornerDownRight, MessageSquarePlus, RotateCcw, Trash2 } from 'lucide-react';
import type { DocumentCommentDTO } from '@edura/shared';
import { Button, EmptyState, Switch, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { confirmAsync } from '@/components/common/confirm';

export interface PendingComment { start: string; end: string; quote: string }

interface Thread { root: DocumentCommentDTO; replies: DocumentCommentDTO[] }

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export function CommentsPanel({
  documentId, comments, meId, canEdit, canManage, pending, onCancelPending, active, onSelect, order, showResolved, onShowResolved, onChanged,
}: {
  documentId: string;
  comments: DocumentCommentDTO[];
  meId: string | null;
  canEdit: boolean;
  canManage: boolean;
  pending: PendingComment | null;
  onCancelPending(): void;
  active: string | null;
  onSelect(id: string | null): void;
  /** Thread id → position in the document (unanchored last). */
  order: Map<string, number>;
  showResolved: boolean;
  onShowResolved(v: boolean): void;
  onChanged(): void;
}) {
  const t = useTranslations('editor.comments');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const key = ['document-comments', documentId];
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [reply, setReply] = useState('');

  const threads = useMemo<Thread[]>(() => {
    const roots = comments.filter((c) => !c.threadId);
    const list = roots.map((root) => ({ root, replies: comments.filter((c) => c.threadId === root.id) }));
    return list
      .filter((t) => showResolved || !t.root.resolved)
      .sort((a, b) => (order.get(a.root.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.root.id) ?? Number.MAX_SAFE_INTEGER) || a.root.createdAt.localeCompare(b.root.createdAt));
  }, [comments, order, showResolved]);
  const resolvedCount = comments.filter((c) => !c.threadId && c.resolved).length;

  const done = () => { void qc.invalidateQueries({ queryKey: key }); onChanged(); };
  const create = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post<DocumentCommentDTO>(`/documents/${documentId}/comments`, body),
    onSuccess: (c) => { done(); if (!c.threadId) { setDraft(''); onCancelPending(); onSelect(c.id); } else { setReply(''); setReplyTo(null); } },
    onError: (e) => toast.error(err(e, t('addError'))),
  });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api.patch(`/documents/${documentId}/comments/${id}`, body),
    onSuccess: done,
    onError: (e) => toast.error(err(e, t('updateError'))),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/documents/${documentId}/comments/${id}`),
    onSuccess: done,
    onError: (e) => toast.error(err(e, t('deleteError'))),
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {pending && (
        <form method="post"
          className="space-y-2 border-b border-border p-3"
          onSubmit={(e) => { e.preventDefault(); if (draft.trim()) create.mutate({ body: draft.trim(), anchorStart: pending.start, anchorEnd: pending.end, quote: pending.quote }); }}
        >
          <blockquote className="line-clamp-3 border-l-2 border-caution pl-2 text-xs text-fg-muted">{pending.quote}</blockquote>
          <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t('placeholder')} autoFocus rows={3} maxLength={10_000} aria-label={t('newComment')} />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => { setDraft(''); onCancelPending(); }}>{tc('cancel')}</Button>
            <Button type="submit" size="sm" disabled={!draft.trim()} loading={create.isPending}>{t('submit')}</Button>
          </div>
        </form>
      )}
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2 text-xs text-fg-muted">
        <span>{t('threads', { count: threads.length })}</span>
        <label className="flex items-center gap-2">{t('showResolved', { count: resolvedCount })} <Switch checked={showResolved} onCheckedChange={onShowResolved} aria-label={t('showResolvedAria')} /></label>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
        {!threads.length && !pending && (
          <EmptyState icon={<MessageSquarePlus />} title={t('emptyTitle')} description={t('emptyDescription')} />
        )}
        {threads.map(({ root, replies }) => {
          const isActive = active === root.id;
          const canResolve = canEdit || root.authorId === meId;
          return (
            <article
              key={root.id}
              className={cn('rounded-lg border p-3 text-sm transition-colors', isActive ? 'border-caution bg-surface shadow-raised' : 'border-border bg-surface', root.resolved && 'opacity-70')}
              onClick={() => onSelect(isActive ? null : root.id)}
              aria-label={t('commentBy', { name: root.authorName })}
            >
              {root.quote && <blockquote className="mb-2 line-clamp-2 border-l-2 border-caution pl-2 text-xs text-fg-muted">{root.quote}</blockquote>}
              {!order.has(root.id) && root.anchorStart && <p className="mb-1 text-2xs text-fg-subtle">{t('textDeleted')}</p>}
              {[root, ...replies].map((c) => (
                <div key={c.id} className={cn('group', c.threadId && 'mt-2 border-t border-border pt-2')}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-xs font-medium">{c.threadId && <CornerDownRight className="mr-1 inline h-3 w-3" />}{c.authorName}</span>
                    <span className="shrink-0 text-2xs text-fg-subtle">{when(c.createdAt)}</span>
                  </div>
                  <p className="mt-0.5 whitespace-pre-wrap break-words">{c.body}</p>
                  {(c.authorId === meId || canManage) && (
                    <button
                      type="button" className="mt-1 hidden text-2xs text-fg-subtle hover:text-negative group-hover:inline-flex items-center gap-1"
                      onClick={(e) => { e.stopPropagation(); void confirmAsync(c.threadId ? t('confirmDeleteReply') : t('confirmDeleteThread')).then((ok) => { if (ok) remove.mutate(c.id); }); }}
                    ><Trash2 className="h-3 w-3" /> {tc('delete')}</button>
                  )}
                </div>
              ))}
              <div className="mt-2 flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                {replyTo === root.id ? (
                  <form method="post" className="w-full space-y-2" onSubmit={(e) => { e.preventDefault(); if (reply.trim()) create.mutate({ body: reply.trim(), threadId: root.id }); }}>
                    <Textarea value={reply} onChange={(e) => setReply(e.target.value)} rows={2} placeholder={t('replyPlaceholder')} autoFocus aria-label={t('reply')} />
                    <div className="flex justify-end gap-2">
                      <Button type="button" size="sm" variant="ghost" onClick={() => setReplyTo(null)}>{tc('cancel')}</Button>
                      <Button type="submit" size="sm" disabled={!reply.trim()} loading={create.isPending}>{t('reply')}</Button>
                    </div>
                  </form>
                ) : (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => { setReplyTo(root.id); setReply(''); }}>{t('reply')}</Button>
                    {canResolve && (
                      <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: root.id, body: { resolved: !root.resolved } })}>
                        {root.resolved ? <><RotateCcw className="h-3.5 w-3.5" /> {t('reopen')}</> : <><Check className="h-3.5 w-3.5" /> {t('resolve')}</>}
                      </Button>
                    )}
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}

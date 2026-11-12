'use client';
// Phase 7 — B6: verify / lock / colour flag controls and threaded comments for one cell (inside the cell panel).
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, CheckCircle2, CornerDownRight, Flag, Lock, LockOpen, MessageSquare, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { GRID_CELL_FLAGS, type GridCellCommentDTO, type GridCellFlag, type GridCellMarkDTO } from '@edura/shared';
import { Button, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errMsg, timeAgo } from '@/components/vault/shared';
import { useMe } from '@/lib/hooks';
import { FLAG_STYLES } from './overlay';

export function CellMarkIcons({ mark }: { mark: GridCellMarkDTO | undefined }) {
  const t = useTranslations('gridP7');
  if (!mark) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 self-center">
      {mark.locked && <Lock className="h-3 w-3 text-fg-subtle" aria-label={t('cell.locked')} />}
      {mark.verified && <BadgeCheck className="h-3.5 w-3.5 text-positive" aria-label={t('cell.verified')} />}
      {mark.openCommentCount > 0 && (
        <span className="flex items-center gap-0.5 text-2xs text-fg-muted" aria-label={t('cell.openComments', { n: mark.openCommentCount })}>
          <MessageSquare className="h-3 w-3" />{mark.openCommentCount}
        </span>
      )}
    </span>
  );
}

/** A cell's colour flag: a small dot in the top-right corner (the label is announced through the cell's title). */
export function FlagBar({ flag }: { flag: GridCellFlag | null | undefined }) {
  const t = useTranslations('gridP7');
  if (!flag) return null;
  return (
    <span role="img" aria-label={t(`flags.${flag}`)} title={t(`flags.${flag}`)}
      className={cn('absolute right-1.5 top-1.5 h-2 w-2 rounded-full ring-2 ring-surface', FLAG_STYLES[flag].dot)} />
  );
}

export function FlagPicker({ value, onPick, disabled }: { value: GridCellFlag | null; onPick: (f: GridCellFlag | null) => void; disabled?: boolean }) {
  const t = useTranslations('gridP7');
  return (
    <div className="flex items-center gap-1" role="group" aria-label={t('cell.flag')}>
      {GRID_CELL_FLAGS.map((f) => (
        <button
          key={f} type="button" disabled={disabled} onClick={() => onPick(value === f ? null : f)}
          aria-pressed={value === f} aria-label={t(`flags.${f}`)} title={t(`flags.${f}`)}
          className={cn('h-4 w-4 rounded-full ring-offset-2 ring-offset-surface transition-opacity duration-150 disabled:opacity-40', FLAG_STYLES[f].dot, value === f ? 'ring-2 ring-fg' : 'opacity-50 hover:opacity-100')}
        />
      ))}
    </div>
  );
}

export function CellStateSection({ gridId, cellId, mark, canEdit, onMark }: {
  gridId: string; cellId: string; mark: GridCellMarkDTO | undefined; canEdit: boolean; onMark: (m: GridCellMarkDTO) => void;
}) {
  const t = useTranslations('gridP7');
  const act = useMutation({
    mutationFn: (body: { action: string; flag?: GridCellFlag }) => api.post<GridCellMarkDTO>(`/grids/${gridId}/cells/${cellId}/mark`, body),
    onSuccess: onMark,
    onError: (e) => toast.error(errMsg(e, t('cell.markFailed'))),
  });
  const verified = mark?.verified ?? false;
  const locked = mark?.locked ?? false;
  return (
    <section className="space-y-3">
      <div className="eyebrow mb-2">{t('cell.review')}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" className={cn(verified && 'border-positive/40 bg-positive-soft text-positive hover:bg-positive-soft')} disabled={!canEdit} loading={act.isPending && act.variables?.action.includes('verify')}
          onClick={() => act.mutate({ action: verified ? 'unverify' : 'verify' })} aria-pressed={verified}>
          <CheckCircle2 className="h-4 w-4" />{verified ? t('cell.verified') : t('cell.verify')}
        </Button>
        <Button variant="secondary" size="sm" className={cn(locked && 'bg-surface-3')} disabled={!canEdit} loading={act.isPending && act.variables?.action.includes('lock')}
          onClick={() => act.mutate({ action: locked ? 'unlock' : 'lock' })} aria-pressed={locked}>
          {locked ? <Lock className="h-4 w-4" /> : <LockOpen className="h-4 w-4" />}{locked ? t('cell.locked') : t('cell.lock')}
        </Button>
        <span className="ml-1 flex items-center gap-2 text-xs text-fg-muted"><Flag className="h-4 w-4 text-fg-subtle" />
          <FlagPicker value={mark?.flag ?? null} disabled={!canEdit || act.isPending} onPick={(f) => act.mutate(f ? { action: 'flag', flag: f } : { action: 'unflag' })} />
        </span>
      </div>
      {(verified || locked) && <p className="text-xs text-fg-muted">{t('cell.protectedHint')}</p>}
      <CellComments gridId={gridId} cellId={cellId} />
    </section>
  );
}

function CellComments({ gridId, cellId }: { gridId: string; cellId: string }) {
  const t = useTranslations('gridP7');
  const qc = useQueryClient();
  const me = useMe();
  const key = ['grid-cell-comments', gridId, cellId];
  const list = useQuery({ queryKey: key, queryFn: () => api.get<GridCellCommentDTO[]>(`/grids/${gridId}/cells/${cellId}/comments`) });
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const done = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['grid-p7', gridId] }); };
  const add = useMutation({
    mutationFn: () => api.post<GridCellCommentDTO>(`/grids/${gridId}/cells/${cellId}/comments`, { body: draft, ...(replyTo ? { parentId: replyTo } : {}) }),
    onSuccess: () => { setDraft(''); setReplyTo(null); done(); },
    onError: (e) => toast.error(errMsg(e, t('comments.failed'))),
  });
  const update = useMutation({
    mutationFn: (v: { id: string; resolved: boolean }) => api.patch<GridCellCommentDTO>(`/grids/${gridId}/comments/${v.id}`, { resolved: v.resolved }),
    onSuccess: done,
    onError: (e) => toast.error(errMsg(e, t('comments.failed'))),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/grids/${gridId}/comments/${id}`),
    onSuccess: done,
    onError: (e) => toast.error(errMsg(e, t('comments.failed'))),
  });
  const all = list.data ?? [];
  const roots = all.filter((c) => !c.parentId);
  return (
    <div>
      <div className="eyebrow mb-2">{t('comments.title', { n: all.length })}</div>
      {roots.length === 0 && <p className="mb-2 text-xs text-fg-subtle">{t('comments.empty')}</p>}
      <ul className="space-y-2">
        {roots.map((c) => (
          <li key={c.id} className={cn('rounded-lg border border-border bg-surface-raised px-3 py-2.5', c.resolved && 'opacity-70')}>
            <Comment c={c} mine={c.authorId === me.data?.user.id} onDelete={() => remove.mutate(c.id)} />
            {all.filter((r) => r.parentId === c.id).map((r) => (
              <div key={r.id} className="mt-2 flex gap-1.5 border-t border-border pt-2">
                <CornerDownRight className="mt-0.5 h-3 w-3 shrink-0 text-fg-subtle" />
                <div className="min-w-0 flex-1"><Comment c={r} mine={r.authorId === me.data?.user.id} onDelete={() => remove.mutate(r.id)} /></div>
              </div>
            ))}
            <div className="mt-1.5 flex gap-3 text-2xs">
              <button type="button" className="text-fg-muted hover:text-fg" onClick={() => setReplyTo(c.id)}>{t('comments.reply')}</button>
              <button type="button" className="text-fg-muted hover:text-fg" onClick={() => update.mutate({ id: c.id, resolved: !c.resolved })}>
                {c.resolved ? t('comments.reopen') : t('comments.resolve')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <form method="post" className="mt-2 space-y-1.5" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) add.mutate(); }}>
        {replyTo && (
          <div className="flex items-center justify-between text-2xs text-fg-muted">
            {t('comments.replying')}<button type="button" className="hover:text-fg" onClick={() => setReplyTo(null)}>{t('common.cancel')}</button>
          </div>
        )}
        <Textarea value={draft} maxLength={5000} onChange={(e) => setDraft(e.target.value)} placeholder={t('comments.placeholder')} className="min-h-16" aria-label={t('comments.placeholder')} />
        <div className="flex justify-end"><Button type="submit" size="sm" disabled={!draft.trim()} loading={add.isPending}>{t('comments.post')}</Button></div>
      </form>
    </div>
  );
}

function Comment({ c, mine, onDelete }: { c: GridCellCommentDTO; mine: boolean; onDelete: () => void }) {
  const t = useTranslations('gridP7');
  return (
    <div>
      <div className="flex items-center gap-2 text-2xs text-fg-muted">
        <span className="font-medium text-fg">{c.authorName}</span><span>{timeAgo(c.createdAt)}</span>
        {c.resolved && <span className="text-positive">{t('comments.resolved')}</span>}
        {mine && (
          <button type="button" onClick={onDelete} aria-label={t('comments.delete')} className="ml-auto rounded p-0.5 text-fg-subtle hover:text-negative">
            <Trash2 className="h-3 w-3" />
          </button>
        )}
      </div>
      <p className="mt-0.5 whitespace-pre-wrap text-ui">{c.body}</p>
    </div>
  );
}

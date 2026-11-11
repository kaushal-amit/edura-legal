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
    <span className="flex shrink-0 items-center gap-1">
      {mark.locked && <Lock className="h-3 w-3 text-fg-subtle" aria-label={t('cell.locked')} />}
      {mark.verified && <BadgeCheck className="h-3.5 w-3.5 text-positive" aria-label={t('cell.verified')} />}
      {mark.openCommentCount > 0 && (
        <span className="flex items-center gap-0.5 text-[10px] text-fg-muted" aria-label={t('cell.openComments', { n: mark.openCommentCount })}>
          <MessageSquare className="h-3 w-3" />{mark.openCommentCount}
        </span>
      )}
    </span>
  );
}

export function FlagBar({ flag }: { flag: GridCellFlag | null | undefined }) {
  if (!flag) return null;
  return <span aria-hidden className={cn('absolute inset-y-0 left-0 w-1', FLAG_STYLES[flag].bar)} />;
}

export function FlagPicker({ value, onPick, disabled }: { value: GridCellFlag | null; onPick: (f: GridCellFlag | null) => void; disabled?: boolean }) {
  const t = useTranslations('gridP7');
  return (
    <div className="flex items-center gap-1" role="group" aria-label={t('cell.flag')}>
      {GRID_CELL_FLAGS.map((f) => (
        <button
          key={f} type="button" disabled={disabled} onClick={() => onPick(value === f ? null : f)}
          aria-pressed={value === f} aria-label={t(`flags.${f}`)} title={t(`flags.${f}`)}
          className={cn('h-5 w-5 rounded-full ring-offset-1 ring-offset-surface transition disabled:opacity-40', FLAG_STYLES[f].dot, value === f ? 'ring-2 ring-fg' : 'opacity-60 hover:opacity-100')}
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
      <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('cell.review')}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={verified ? 'primary' : 'secondary'} size="sm" disabled={!canEdit} loading={act.isPending && act.variables?.action.includes('verify')}
          onClick={() => act.mutate({ action: verified ? 'unverify' : 'verify' })} aria-pressed={verified}>
          <CheckCircle2 className="h-3.5 w-3.5" />{verified ? t('cell.verified') : t('cell.verify')}
        </Button>
        <Button variant={locked ? 'primary' : 'secondary'} size="sm" disabled={!canEdit} loading={act.isPending && act.variables?.action.includes('lock')}
          onClick={() => act.mutate({ action: locked ? 'unlock' : 'lock' })} aria-pressed={locked}>
          {locked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}{locked ? t('cell.locked') : t('cell.lock')}
        </Button>
        <span className="flex items-center gap-1.5 text-xs text-fg-muted"><Flag className="h-3.5 w-3.5" />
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
      <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('comments.title', { n: all.length })}</div>
      {roots.length === 0 && <p className="mb-2 text-xs text-fg-subtle">{t('comments.empty')}</p>}
      <ul className="space-y-2">
        {roots.map((c) => (
          <li key={c.id} className={cn('rounded-[var(--radius)] border border-border bg-surface-2 px-2.5 py-2', c.resolved && 'opacity-70')}>
            <Comment c={c} mine={c.authorId === me.data?.user.id} onDelete={() => remove.mutate(c.id)} />
            {all.filter((r) => r.parentId === c.id).map((r) => (
              <div key={r.id} className="mt-2 flex gap-1.5 border-t border-border pt-2">
                <CornerDownRight className="mt-0.5 h-3 w-3 shrink-0 text-fg-subtle" />
                <div className="min-w-0 flex-1"><Comment c={r} mine={r.authorId === me.data?.user.id} onDelete={() => remove.mutate(r.id)} /></div>
              </div>
            ))}
            <div className="mt-1.5 flex gap-3 text-[11px]">
              <button type="button" className="text-fg-muted hover:text-fg" onClick={() => setReplyTo(c.id)}>{t('comments.reply')}</button>
              <button type="button" className="text-fg-muted hover:text-fg" onClick={() => update.mutate({ id: c.id, resolved: !c.resolved })}>
                {c.resolved ? t('comments.reopen') : t('comments.resolve')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <form className="mt-2 space-y-1.5" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) add.mutate(); }}>
        {replyTo && (
          <div className="flex items-center justify-between text-[11px] text-fg-muted">
            {t('comments.replying')}<button type="button" className="hover:text-fg" onClick={() => setReplyTo(null)}>{t('common.cancel')}</button>
          </div>
        )}
        <Textarea value={draft} maxLength={5000} onChange={(e) => setDraft(e.target.value)} placeholder={t('comments.placeholder')} className="min-h-14 text-sm" aria-label={t('comments.placeholder')} />
        <div className="flex justify-end"><Button type="submit" size="sm" disabled={!draft.trim()} loading={add.isPending}>{t('comments.post')}</Button></div>
      </form>
    </div>
  );
}

function Comment({ c, mine, onDelete }: { c: GridCellCommentDTO; mine: boolean; onDelete: () => void }) {
  const t = useTranslations('gridP7');
  return (
    <div>
      <div className="flex items-center gap-2 text-[11px] text-fg-muted">
        <span className="font-medium text-fg">{c.authorName}</span><span>{timeAgo(c.createdAt)}</span>
        {c.resolved && <span className="text-positive">{t('comments.resolved')}</span>}
        {mine && (
          <button type="button" onClick={onDelete} aria-label={t('comments.delete')} className="ml-auto rounded p-0.5 text-fg-subtle hover:text-negative">
            <Trash2 className="h-3 w-3" />
          </button>
        )}
      </div>
      <p className="mt-0.5 whitespace-pre-wrap text-[13px]">{c.body}</p>
    </div>
  );
}

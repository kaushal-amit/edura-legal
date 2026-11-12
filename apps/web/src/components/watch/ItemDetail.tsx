'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { Archive, Check, Copy, EyeOff, FileText, Mail, Save, X } from 'lucide-react';
import { toast } from 'sonner';
import type { FileDTO, Paginated, ProjectDTO, WatchEmailDraftDTO, WatchItemDetailDTO, WatchItemDTO } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, DialogFooter, Field, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe, useProjects } from '@/lib/hooks';
import { RelevanceChip, errMsg, shortDate } from './shared';
import { GapAnalysis } from './GapAnalysis'; // Phase 8 - H

/** Right column: one item with its reason, source link, full text and actions. */
export function ItemDetail({ row, onClose }: { row: WatchItemDTO; onClose: () => void }) {
  const t = useTranslations('watchL.item');
  const qc = useQueryClient();
  const me = useMe();
  const canAct = !!me.data && me.data.role !== 'viewer';
  // Local status so the buttons update at once; the list refetches in the background.
  const [status, setLocalStatus] = useState(row.status);
  useEffect(() => { setLocalStatus(row.status); }, [row.matchId, row.status]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [draftOpen, setDraftOpen] = useState(false);

  const detail = useQuery({
    queryKey: ['watch', 'item', row.item.id],
    queryFn: () => api.get<WatchItemDetailDTO>(`/watch/items/${row.item.id}`),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['watch', 'items'] });
    void qc.invalidateQueries({ queryKey: ['watch', 'profiles'] });
  };

  // Optimistic: the buttons and the list row change at once; both roll back if the server refuses.
  const setStatus = useMutation({
    mutationFn: (status: 'read' | 'dismissed' | 'new') => api.patch<WatchItemDTO>(`/watch/matches/${row.matchId}`, { status }),
    onMutate: async (next) => {
      const prevStatus = status;
      setLocalStatus(next);
      await qc.cancelQueries({ queryKey: ['watch', 'items'] });
      const prev = qc.getQueriesData<InfiniteData<Paginated<WatchItemDTO>>>({ queryKey: ['watch', 'items'] });
      qc.setQueriesData<InfiniteData<Paginated<WatchItemDTO>>>({ queryKey: ['watch', 'items'] }, (d) => d && ({
        ...d, pages: d.pages.map((pg) => ({ ...pg, items: pg.items.map((r) => (r.matchId === row.matchId ? { ...r, status: next } : r)) })),
      }));
      return { prev, prevStatus };
    },
    onSuccess: (_d, next) => {
      toast.success(next === 'dismissed' ? t('dismissed') : next === 'read' ? t('markedRead') : t('markedUnread'));
      if (next === 'dismissed') onClose();
    },
    onError: (e, _next, ctx) => {
      if (ctx) { setLocalStatus(ctx.prevStatus); for (const [key, data] of ctx.prev) qc.setQueryData(key, data); }
      toast.error(errMsg(e, t('updateFailed')));
    },
    onSettled: refresh,
  });

  return (
    <article aria-label={t('itemDetail')} className="flex min-h-0 flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-subtle">
          <RelevanceChip relevance={row.relevance} />
          <Badge variant="outline">{row.item.feedName}</Badge>
          {row.item.jurisdiction && <Badge variant="outline">{row.item.jurisdiction}</Badge>}
          <span className="tabular-nums">{t('published', { date: shortDate(row.item.publishedAt) })}</span>
        </div>
        <button type="button" onClick={onClose} aria-label={t('closeItem')} className="rounded-md p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] xl:hidden">
          <X className="h-4 w-4" />
        </button>
      </div>

      <h2 className="font-display text-xl leading-snug">{row.item.title}</h2>

      <section className="rounded-lg border border-border bg-surface-raised p-3.5">
        <h3 className="mb-1 eyebrow">{t('whyMatched', { profile: row.profileName })}</h3>
        <p className="text-ui leading-relaxed text-fg-muted">{row.rationale || t('noReason')}</p>
      </section>

      <GapAnalysis matchId={row.matchId} canRun={canAct} />{/* Phase 8 - H */}

      <a
        href={row.item.url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex w-fit items-center gap-1.5 text-ui font-medium text-accent hover:underline"
      >
        {t('openSource')}
        <span aria-hidden>↗</span>
      </a>

      {row.item.summary && <p className="text-ui leading-relaxed">{row.item.summary}</p>}

      {detail.isLoading && <div className="space-y-2"><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /><Skeleton className="h-4 w-2/3" /></div>}
      {detail.data?.content && detail.data.content !== row.item.summary && (
        <details className="group rounded-lg border border-border">
          <summary className="cursor-pointer select-none px-3 py-2 text-ui font-medium text-fg-muted hover:text-fg">{t('fullText')}</summary>
          <div className="max-h-72 overflow-auto whitespace-pre-wrap border-t border-border px-3 py-2.5 text-ui leading-relaxed text-fg-muted">
            {detail.data.content}
          </div>
        </details>
      )}

      {canAct && (
        <div className="mt-1 flex flex-col gap-2 border-t border-border pt-4">
          <div className="flex flex-wrap gap-2">
            {status === 'new' ? (
              <Button variant="secondary" size="sm" onClick={() => setStatus.mutate('read')}>
                <Check className="h-3.5 w-3.5" />{t('markRead')}
              </Button>
            ) : status === 'read' ? (
              <Button variant="ghost" size="sm" onClick={() => setStatus.mutate('new')}>{t('markUnread')}</Button>
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => setSaveOpen(true)} disabled={status === 'dismissed'}>
              <Save className="h-3.5 w-3.5" />{t('saveToVault')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setDraftOpen(true)}>
              <Mail className="h-3.5 w-3.5" />{t('draftEmail')}
            </Button>
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setStatus.mutate('dismissed')} loading={setStatus.isPending && setStatus.variables === 'dismissed'}>
              <EyeOff className="h-3.5 w-3.5" />{t('dismiss')}
            </Button>
          </div>
          {status === 'saved' && <p className="text-xs text-positive">{t('savedNote')}</p>}
        </div>
      )}

      {canAct && (
        <>
          {saveOpen && <SaveToVaultDialog open={saveOpen} onOpenChange={setSaveOpen} item={row} onSaved={refresh} />}
          {draftOpen && <DraftEmailDialog open={draftOpen} onOpenChange={setDraftOpen} item={row} />}
        </>
      )}
    </article>
  );
}

function SaveToVaultDialog({ open, onOpenChange, item, onSaved }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  item: WatchItemDTO;
  onSaved: () => void;
}) {
  const t = useTranslations('watchL.item');
  const projects = useProjects(open);
  const writable = (projects.data ?? []).filter((p: ProjectDTO) => p.permission !== 'view');
  const [projectId, setProjectId] = useState('');

  useEffect(() => { if (open) setProjectId(writable[0]?.id ?? ''); }, [open, projects.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () => api.post<FileDTO>(`/watch/items/${item.item.id}/save-to-vault`, { projectId }),
    onSuccess: (f) => {
      toast.success(t('savedToast', { name: f.name }));
      onSaved();
      onOpenChange(false);
    },
    onError: (e) => toast.error(errMsg(e, t('saveVaultFailed'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('saveToVault')} description={t('saveDesc')}>
        {projects.isLoading && <Skeleton className="h-9 w-full" />}
        {projects.data && writable.length === 0 && (
          <p className="text-ui text-fg-muted">{t('needEditAccess')}</p>
        )}
        {writable.length > 0 && (
          <form method="post" className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (projectId) save.mutate(); }}>
            <Field label={t('project')} htmlFor="watch-vault-project">
              <Select id="watch-vault-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                {writable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <DialogFooter>
              <Button variant="ghost" type="button" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
              <Button type="submit" loading={save.isPending} disabled={!projectId}><FileText className="h-3.5 w-3.5" aria-hidden />{t('save')}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DraftEmailDialog({ open, onOpenChange, item }: { open: boolean; onOpenChange: (o: boolean) => void; item: WatchItemDTO }) {
  const t = useTranslations('watchL.item');
  const [draft, setDraft] = useState<WatchEmailDraftDTO | null>(null);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');

  const generate = useMutation({
    mutationFn: () => api.post<WatchEmailDraftDTO>(`/watch/items/${item.item.id}/draft-email`, { profileId: item.profileId }),
    onSuccess: (d) => { setDraft(d); setSubject(d.subject); setBody(d.body); },
    onError: (e) => toast.error(errMsg(e, t('draftFailed'))),
  });

  useEffect(() => {
    if (open && !draft && !generate.isPending) generate.mutate();
    if (!open) { setDraft(null); }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`Subject: ${subject}\n\n${body}`);
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  };

  const saveToLibrary = useMutation({
    mutationFn: () => api.post('/library', { title: subject.slice(0, 200) || t('clientAlert'), body, tags: ['watch-alert'], published: false }),
    onSuccess: () => { toast.success(t('savedLibrary')); onOpenChange(false); },
    onError: (e) => toast.error(errMsg(e, t('saveLibraryFailed'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('draftEmail')} description={t('draftDesc')}>
        {generate.isPending && !draft && <div className="space-y-2"><Skeleton className="h-9 w-full" /><Skeleton className="h-48 w-full" /></div>}
        {draft && (
          <div className="flex flex-col gap-3">
            <Field label={t('subject')} htmlFor="watch-email-subject">
              <Input id="watch-email-subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
            </Field>
            <Field label={t('body')} htmlFor="watch-email-body">
              <Textarea id="watch-email-body" rows={12} value={body} onChange={(e) => setBody(e.target.value)} className="leading-relaxed" />
            </Field>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => generate.mutate()} loading={generate.isPending}>{t('regenerate')}</Button>
              <Button variant="secondary" size="sm" onClick={copy}><Copy className="h-3.5 w-3.5" />{t('copy')}</Button>
              <Button variant="secondary" size="sm" onClick={() => saveToLibrary.mutate()} loading={saveToLibrary.isPending}>
                <Archive className="h-3.5 w-3.5" />{t('saveToLibrary')}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}


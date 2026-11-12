'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BookMarked, Copy, FileUp, Globe2, Lock, MessageSquarePlus, Plus, Search, Trash2, X } from 'lucide-react';
import type { LibraryItemDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { usePromptDraft } from '@/lib/assist';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import {
  Badge, Button, Card, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Input, PageHeader, Skeleton, Tooltip,
} from '@/components/ui';
// Phase 8 — G (G15): unified Library (All view, kinds, practice areas, templates).
import { useTranslations } from 'next-intl';
import { FileText } from 'lucide-react';
import {
  LibraryAllView, LibraryTabs, PracticeAreaFilter, useLibraryAll, type LibraryTab,
} from '@/components/library-p8/LibraryAll';
import dynamic from 'next/dynamic';

// Create / import / upload dialogs load when opened.
const CreatePromptDialog = dynamic(() => import('@/components/library/LibraryDialogs').then((m) => m.CreatePromptDialog), { ssr: false });
const ImportCsvDialog = dynamic(() => import('@/components/library/LibraryDialogs').then((m) => m.ImportCsvDialog), { ssr: false });
const UploadTemplateDialog = dynamic(() => import('@/components/library-p8/LibraryAll').then((m) => m.UploadTemplateDialog), { ssr: false });

function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function LibraryPage() {
  const me = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const queue = usePromptDraft((s) => s.queue);
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('');
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [viewing, setViewing] = useState<LibraryItemDTO | null>(null);
  const [deleting, setDeleting] = useState<LibraryItemDTO | null>(null);
  const q = useDebounced(search.trim());
  // Phase 8 — G: kind tabs (prompts keep the original view), practice-area filter, template upload.
  const tp8 = useTranslations('libraryP8');
  const tl = useTranslations('libraryL');
  const tc = useTranslations('common');
  const [tab, setTab] = useState<LibraryTab>('all');
  const [practiceArea, setPracticeArea] = useState('');
  const [uploadingTemplate, setUploadingTemplate] = useState(false);
  const all = useLibraryAll(tab === 'prompt' ? 'all' : tab, q, practiceArea);
  const counts = useLibraryAll('all', '', '').data;

  const items = useQuery({
    queryKey: ['library', { q, tag }],
    queryFn: () => {
      const p = new URLSearchParams();
      if (q) p.set('q', q);
      if (tag) p.set('tag', tag);
      const qs = p.toString();
      return api.get<LibraryItemDTO[]>('/library' + (qs ? `?${qs}` : ''));
    },
    placeholderData: keepPreviousData,
    // Only the Prompts tab shows these; the page opens on "All" (useLibraryAll), so this loads when that tab opens.
    enabled: tab === 'prompt',
  });

  // Remember every tag seen so the filter row does not collapse when a filter is applied.
  const [tags, setTags] = useState<string[]>([]);
  useEffect(() => {
    if (!items.data) return;
    setTags((prev) => {
      const next = Array.from(new Set([...prev, ...items.data.flatMap((i) => i.tags)])).sort((a, b) => a.localeCompare(b));
      return next.length === prev.length ? prev : next;
    });
  }, [items.data]);

  const canCreate = me.data?.role !== 'viewer';
  const admin = isAdminRole(me.data?.role);

  function sendToAssist(item: LibraryItemDTO) {
    api.post(`/library/${item.id}/use`).catch(() => undefined);
    queue(item.body);
    router.push('/');
  }

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/library/${id}`),
    onSuccess: () => {
      toast.success(tl('promptDeleted'));
      setDeleting(null);
      setViewing(null);
      qc.invalidateQueries({ queryKey: ['library'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const filtered = Boolean(q || tag);

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        title={tl('title')}
        subtitle={tp8('subtitle')}
        bordered={false}
        actions={canCreate && (
          <>
            <Button variant="secondary" onClick={() => setUploadingTemplate(true)}><FileText className="h-4 w-4" /> {tp8('templates.button')}</Button>
            <Button variant="secondary" onClick={() => setImporting(true)}><FileUp className="h-4 w-4" /> {tl('importCsv')}</Button>
            <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> {tl('newPrompt')}</Button>
          </>
        )}
      >
        <LibraryTabs value={tab} onChange={setTab} counts={counts?.counts} />
      </PageHeader>

      <div className="flex flex-col gap-3 px-4 pt-5 sm:px-8">
        <PracticeAreaFilter value={practiceArea} onChange={setPracticeArea} areas={counts?.practiceAreas ?? []} />
        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={tl('searchPrompts')} aria-label={tl('searchPrompts')} className="pl-9 pr-8" />
          {search && (
            <button type="button" aria-label={tl('clearSearch')} onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-fg-subtle hover:text-fg">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {tab === 'prompt' && tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={tl('filterByTag')}>
            {['', ...tags].map((t) => (
              <button
                key={t || '__all'}
                type="button"
                aria-pressed={tag === t}
                onClick={() => setTag(t)}
                className={cn(
                  'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                  tag === t ? 'border-fg bg-fg text-bg' : 'border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg',
                )}
              >
                {t || tl('allTags')}
              </button>
            ))}
          </div>
        )}
      </div>

      {tab !== 'prompt' ? (
        <div className="flex-1 px-4 pb-10 pt-5 sm:px-8">
          <LibraryAllView data={all.data} loading={all.isLoading} error={all.error} onRetry={() => all.refetch()}
            onUsePrompt={(body, id) => { api.post(`/library/${id}/use`).catch(() => undefined); queue(body); router.push('/'); }} />
        </div>
      ) : (
      <div className="flex-1 px-4 pb-10 pt-5 sm:px-8">
        {items.isLoading && (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-[148px] rounded-lg" />)}
          </div>
        )}
        {items.isError && (
          <ErrorState title={tp8('loadFailed')} description={errorMessage(items.error)} onRetry={() => items.refetch()} />
        )}
        {items.data && items.data.length === 0 && (
          filtered ? (
            <EmptyState icon={<Search />} title={tl('noMatchTitle')} description={tl('noMatchDesc')} action={<Button variant="secondary" onClick={() => { setSearch(''); setTag(''); }}>{tl('clearFilters')}</Button>} />
          ) : (
            <EmptyState
              icon={<BookMarked />}
              title={tl('emptyTitle')}
              description={tl('emptyDesc')}
              action={canCreate && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> {tl('newPrompt')}</Button>}
            />
          )
        )}
        {items.data && items.data.length > 0 && (
          <ul className={cn('grid gap-3 md:grid-cols-2 xl:grid-cols-3', items.isPlaceholderData && 'opacity-60')}>
            {items.data.map((item) => (
              <li key={item.id}>
                <Card interactive className="group flex h-full flex-col">
                  <button type="button" onClick={() => setViewing(item)} className="flex flex-1 flex-col gap-1.5 rounded-t-lg p-4 text-left">
                    <span className="flex items-start justify-between gap-2">
                      <span className="line-clamp-2 text-sm font-medium leading-snug">{item.title}</span>
                      {item.published ? <Badge className="shrink-0"><Globe2 className="h-3 w-3" /> {tl('workspace')}</Badge> : <Badge className="shrink-0"><Lock className="h-3 w-3" /> {tl('private')}</Badge>}
                    </span>
                    <span className="line-clamp-3 text-ui leading-relaxed text-fg-muted">{item.body}</span>
                    {item.tags.length > 0 && (
                      <span className="mt-1 flex flex-wrap gap-1">
                        {item.tags.slice(0, 4).map((t) => <span key={t} className="rounded-md bg-surface-2 px-1.5 py-0.5 text-2xs text-fg-muted">{t}</span>)}
                        {item.tags.length > 4 && <span className="text-2xs text-fg-subtle">+{item.tags.length - 4}</span>}
                      </span>
                    )}
                  </button>
                  <div className="flex items-center gap-1 border-t border-border px-3 py-2">
                    <span className="min-w-0 flex-1 truncate text-2xs text-fg-subtle">
                      {tl('usedBy', { owner: item.ownerId === me.data?.user.id ? tl('you') : item.ownerName, count: item.useCount })}
                    </span>
                    {canCreate && (
                      <Button variant="ghost" size="sm" onClick={() => sendToAssist(item)}>
                        <MessageSquarePlus className="h-3.5 w-3.5" /> {tp8('use')}
                      </Button>
                    )}
                    {(item.ownerId === me.data?.user.id || admin) && (
                      <Tooltip content={tc('delete')}>
                        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={tl('deleteAria', { title: item.title })} onClick={() => setDeleting(item)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </Tooltip>
                    )}
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>

      )}

      {creating && <CreatePromptDialog onClose={() => setCreating(false)} />}
      {uploadingTemplate && <UploadTemplateDialog onClose={() => setUploadingTemplate(false)} />}
      {importing && <ImportCsvDialog onClose={() => setImporting(false)} />}

      {viewing && (
        <Dialog open onOpenChange={(o) => !o && setViewing(null)}>
          <DialogContent title={viewing.title} description={viewing.ownerId === me.data?.user.id ? tl('metaOwn', { visibility: viewing.published ? tl('published') : tl('private') }) : tl('metaOther', { visibility: viewing.published ? tl('published') : tl('private'), owner: viewing.ownerName })} className="w-[min(680px,calc(100vw-32px))]">
            <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-surface-2 p-4 text-ui leading-relaxed">{viewing.body}</div>
            {viewing.tags.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1">{viewing.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div>
            )}
            <DialogFooter className="mt-5">
              <Button variant="secondary" onClick={() => navigator.clipboard.writeText(viewing.body).then(() => toast.success(tl('copied')), () => toast.error(tl('copyFailed')))}>
                <Copy className="h-4 w-4" /> {tl('copy')}
              </Button>
              {canCreate && <Button onClick={() => sendToAssist(viewing)}><MessageSquarePlus className="h-4 w-4" /> {tl('useInAssist')}</Button>}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {deleting && (
        <Dialog open onOpenChange={(o) => !o && setDeleting(null)}>
          <DialogContent title={tl('deleteTitle')} description={tl(deleting.published ? 'deleteDescShared' : 'deleteDescPrivate', { title: deleting.title })} className="w-[min(440px,calc(100vw-32px))]">
            <DialogFooter>
              <Button variant="ghost" onClick={() => setDeleting(null)}>{tc('cancel')}</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate(deleting.id)}>{tc('delete')}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BookMarked, Copy, FileUp, Globe2, Lock, MessageSquarePlus, Plus, Search, Trash2, X } from 'lucide-react';
import type { LibraryItemDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { usePromptDraft } from '@/lib/assist';
import { errorMessage, isAdminRole, useMe } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import {
  Badge, Button, Card, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Select, Input, PageHeader, Skeleton, Switch, Textarea, Tooltip,
} from '@/components/ui';
// Phase 8 — G (G15): unified Library (All view, kinds, practice areas, templates).
import { useTranslations } from 'next-intl';
import { FileText } from 'lucide-react';
import { PRACTICE_AREAS } from '@edura/shared';
import {
  LibraryAllView, LibraryTabs, PracticeAreaFilter, UploadTemplateDialog, parseAreas, useLibraryAll, type LibraryTab,
} from '@/components/library-p8/LibraryAll';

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

function parseTags(raw: string): string[] {
  return Array.from(new Set(raw.split(',').map((t) => t.trim()).filter(Boolean)));
}

function CreatePromptDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [tagText, setTagText] = useState('');
  const [published, setPublished] = useState(false);
  const [kind, setKind] = useState<'prompt' | 'example'>('prompt'); // Phase 8 — G
  const [areaText, setAreaText] = useState('');
  const tp8 = useTranslations('libraryP8');
  const tl = useTranslations('libraryL');
  const tc = useTranslations('common');
  const tags = useMemo(() => parseTags(tagText), [tagText]);
  const tagError = tags.length > 20 ? tl('tagsMax') : tags.some((t) => t.length > 40) ? tl('tagLength') : null;
  const valid = title.trim() && body.trim() && !tagError;

  const create = useMutation({
    mutationFn: () => api.post<LibraryItemDTO>('/library', { title: title.trim(), body: body.trim(), tags, published, kind, practiceAreas: parseAreas(areaText) }),
    onSuccess: () => {
      toast.success(tl('promptSaved'));
      qc.invalidateQueries({ queryKey: ['library'] });
      qc.invalidateQueries({ queryKey: ['library-all'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={tl('newPrompt')} description={tl('newPromptDesc')} className="w-[min(620px,calc(100vw-32px))]">
        <form onSubmit={(e) => { e.preventDefault(); if (valid) create.mutate(); }} className="flex flex-col gap-4">
          <Field label={tl('fieldTitle')} htmlFor="lib-title">
            <Input id="lib-title" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={tl('titlePlaceholder')} />
          </Field>
          <Field label={tl('fieldPrompt')} htmlFor="lib-body" hint={tl('promptCount', { count: body.length })}>
            <Textarea id="lib-body" rows={8} maxLength={20_000} value={body} onChange={(e) => setBody(e.target.value)} placeholder={tl('promptPlaceholder')} />
          </Field>
          <Field label={tp8('itemKind')} htmlFor="lib-kind">
            <Select className="w-full" id="lib-kind" value={kind} onChange={(e) => setKind(e.target.value as 'prompt' | 'example')}>
              <option value="prompt">{tp8('kinds.prompt')}</option>
              <option value="example">{tp8('kinds.example')}</option>
            </Select>
          </Field>
          <Field label={tp8('practiceArea')} htmlFor="lib-areas" hint={tp8('practiceAreasHint')}>
            <Input id="lib-areas" value={areaText} onChange={(e) => setAreaText(e.target.value)} list="lib-practice-areas" placeholder={PRACTICE_AREAS[1]} />
          </Field>
          <datalist id="lib-practice-areas">{PRACTICE_AREAS.map((a) => <option key={a} value={a} />)}</datalist>
          <Field label={tl('fieldTags')} htmlFor="lib-tags" hint={tagError ? <span className="text-negative">{tagError}</span> : tl('tagsHint')}>
            <Input id="lib-tags" value={tagText} onChange={(e) => setTagText(e.target.value)} placeholder={tl('tagsPlaceholder')} />
          </Field>
          <label className="flex items-center justify-between gap-4 rounded-md border border-border px-3 py-2.5">
            <span>
              <span className="block text-ui font-medium">{tl('publishLabel')}</span>
              <span className="block text-xs text-fg-subtle">{tl('publishHint')}</span>
            </span>
            <Switch checked={published} onCheckedChange={setPublished} aria-label={tl('publishLabel')} />
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <Button type="submit" loading={create.isPending} disabled={!valid}>{tl('savePrompt')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ImportCsvDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const tl = useTranslations('libraryL');
  const tc = useTranslations('common');
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);

  const upload = useMutation({
    mutationFn: async () => {
      // This endpoint takes a single multipart field named "file".
      const fd = new FormData();
      fd.append('file', file!);
      const res = await fetch(api.url('/library/import'), { method: 'POST', credentials: 'include', body: fd });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message = data && typeof data === 'object' && 'message' in data ? String((data as { message: unknown }).message) : res.statusText;
        throw new ApiError(res.status, message || tl('importFailed'), data);
      }
      return data as { imported: number };
    },
    onSuccess: ({ imported }) => {
      toast.success(tl('imported', { count: imported }));
      qc.invalidateQueries({ queryKey: ['library'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={tl('importTitle')} description={tl('importDesc')} className="w-[min(520px,calc(100vw-32px))]">
        <div className="flex flex-col gap-4">
          <div className="rounded-md bg-surface-2 px-3 py-2.5 text-xs leading-relaxed text-fg-muted">
            {tl.rich('importHeader', { c: (chunks) => <code className="rounded bg-surface-3 px-1">{chunks}</code> })}
          </div>
          <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <button
            type="button"
            onClick={() => input.current?.click()}
            className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-border-strong px-4 py-7 text-center transition-colors hover:bg-surface-2"
          >
            <FileUp className="h-5 w-5 text-fg-subtle" />
            <span className="text-ui font-medium">{file ? file.name : tl('chooseCsv')}</span>
            <span className="text-xs text-fg-subtle">{file ? tl('fileInfo', { size: (file.size / 1024).toFixed(1) }) : tl('rowsLimit')}</span>
          </button>
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <Button loading={upload.isPending} disabled={!file} onClick={() => upload.mutate()}>{tl('import')}</Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

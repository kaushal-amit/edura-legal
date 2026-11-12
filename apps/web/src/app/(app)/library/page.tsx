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
  Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, PageHeader, Skeleton, Switch, Textarea, Tooltip,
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
      toast.success('Prompt deleted');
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
        title="Library"
        subtitle={tp8('subtitle')}
        actions={canCreate && (
          <>
            <Button variant="outline" onClick={() => setUploadingTemplate(true)}><FileText className="h-4 w-4" /> {tp8('templates.button')}</Button>
            <Button variant="outline" onClick={() => setImporting(true)}><FileUp className="h-4 w-4" /> Import CSV</Button>
            <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New prompt</Button>
          </>
        )}
      />

      <div className="flex flex-col gap-3 px-4 pt-5 sm:px-8">
        <LibraryTabs value={tab} onChange={setTab} counts={counts?.counts} />
        <PracticeAreaFilter value={practiceArea} onChange={setPracticeArea} areas={counts?.practiceAreas ?? []} />
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search prompts" aria-label="Search prompts" className="pl-9 pr-8" />
          {search && (
            <button type="button" aria-label="Clear search" onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-fg-subtle hover:text-fg">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {tab === 'prompt' && tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by tag">
            {['', ...tags].map((t) => (
              <button
                key={t || '__all'}
                type="button"
                aria-pressed={tag === t}
                onClick={() => setTag(t)}
                className={cn(
                  'rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
                  tag === t ? 'border-transparent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:border-border-strong hover:text-fg',
                )}
              >
                {t || 'All'}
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
          <EmptyState title="The library could not be loaded" description={errorMessage(items.error)} action={<Button variant="outline" onClick={() => items.refetch()}>Retry</Button>} />
        )}
        {items.data && items.data.length === 0 && (
          filtered ? (
            <EmptyState icon={<Search className="h-6 w-6" />} title="No prompts match" description="Try a different search or clear the tag filter." action={<Button variant="outline" onClick={() => { setSearch(''); setTag(''); }}>Clear filters</Button>} />
          ) : (
            <EmptyState
              icon={<BookMarked className="h-7 w-7" />}
              title="No saved prompts yet"
              description="Save the prompts that work well, then insert them from the Library button in any prompt box."
              action={canCreate && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New prompt</Button>}
            />
          )
        )}
        {items.data && items.data.length > 0 && (
          <ul className={cn('grid gap-3 md:grid-cols-2 xl:grid-cols-3', items.isPlaceholderData && 'opacity-60')}>
            {items.data.map((item) => (
              <li key={item.id}>
                <Card className="group flex h-full flex-col transition-colors hover:border-border-strong">
                  <button type="button" onClick={() => setViewing(item)} className="flex flex-1 flex-col gap-1.5 rounded-t-lg p-4 text-left">
                    <span className="flex items-start justify-between gap-2">
                      <span className="line-clamp-2 text-sm font-medium leading-snug">{item.title}</span>
                      {item.published ? <Badge tone="accent" className="shrink-0"><Globe2 className="h-3 w-3" /> Workspace</Badge> : <Badge className="shrink-0"><Lock className="h-3 w-3" /> Private</Badge>}
                    </span>
                    <span className="line-clamp-3 text-[13px] leading-relaxed text-fg-muted">{item.body}</span>
                    {item.tags.length > 0 && (
                      <span className="mt-1 flex flex-wrap gap-1">
                        {item.tags.slice(0, 4).map((t) => <span key={t} className="rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-fg-muted">{t}</span>)}
                        {item.tags.length > 4 && <span className="text-[11px] text-fg-subtle">+{item.tags.length - 4}</span>}
                      </span>
                    )}
                  </button>
                  <div className="flex items-center gap-1 border-t border-border px-3 py-2">
                    <span className="min-w-0 flex-1 truncate text-[11px] text-fg-subtle">
                      {item.ownerId === me.data?.user.id ? 'You' : item.ownerName} · used {item.useCount} {item.useCount === 1 ? 'time' : 'times'}
                    </span>
                    {canCreate && (
                      <Button variant="ghost" size="sm" onClick={() => sendToAssist(item)}>
                        <MessageSquarePlus className="h-3.5 w-3.5" /> Use
                      </Button>
                    )}
                    {(item.ownerId === me.data?.user.id || admin) && (
                      <Tooltip content="Delete">
                        <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`Delete ${item.title}`} onClick={() => setDeleting(item)}>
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
          <DialogContent title={viewing.title} description={`${viewing.published ? 'Published to the workspace' : 'Private'} · by ${viewing.ownerId === me.data?.user.id ? 'you' : viewing.ownerName}`} className="w-[min(680px,calc(100vw-32px))]">
            <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-surface-2 p-4 text-[13px] leading-relaxed">{viewing.body}</div>
            {viewing.tags.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1">{viewing.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="outline" onClick={() => navigator.clipboard.writeText(viewing.body).then(() => toast.success('Copied'), () => toast.error('Could not copy to the clipboard'))}>
                <Copy className="h-4 w-4" /> Copy
              </Button>
              {canCreate && <Button onClick={() => sendToAssist(viewing)}><MessageSquarePlus className="h-4 w-4" /> Use in Assist</Button>}
            </div>
          </DialogContent>
        </Dialog>
      )}

      {deleting && (
        <Dialog open onOpenChange={(o) => !o && setDeleting(null)}>
          <DialogContent title="Delete prompt?" description={`"${deleting.title}" will be removed${deleting.published ? ' for everyone in the workspace' : ''}. This cannot be undone.`} className="w-[min(440px,calc(100vw-32px))]">
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDeleting(null)}>Cancel</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate(deleting.id)}>Delete</Button>
            </div>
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
  const tags = useMemo(() => parseTags(tagText), [tagText]);
  const tagError = tags.length > 20 ? 'Use at most 20 tags.' : tags.some((t) => t.length > 40) ? 'Each tag can be at most 40 characters.' : null;
  const valid = title.trim() && body.trim() && !tagError;

  const create = useMutation({
    mutationFn: () => api.post<LibraryItemDTO>('/library', { title: title.trim(), body: body.trim(), tags, published, kind, practiceAreas: parseAreas(areaText) }),
    onSuccess: () => {
      toast.success('Prompt saved');
      qc.invalidateQueries({ queryKey: ['library'] });
      qc.invalidateQueries({ queryKey: ['library-all'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="New prompt" description="Save a prompt to reuse from any prompt box." className="w-[min(620px,calc(100vw-32px))]">
        <form onSubmit={(e) => { e.preventDefault(); if (valid) create.mutate(); }} className="flex flex-col gap-4">
          <Field label="Title" htmlFor="lib-title">
            <Input id="lib-title" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Change-of-control clause review" />
          </Field>
          <Field label="Prompt" htmlFor="lib-body" hint={`${body.length.toLocaleString()} / 20,000 characters`}>
            <Textarea id="lib-body" rows={8} maxLength={20_000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write the instructions exactly as you would type them into Assist." />
          </Field>
          <Field label={tp8('itemKind')} htmlFor="lib-kind">
            <select id="lib-kind" value={kind} onChange={(e) => setKind(e.target.value as 'prompt' | 'example')} className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
              <option value="prompt">{tp8('kinds.prompt')}</option>
              <option value="example">{tp8('kinds.example')}</option>
            </select>
          </Field>
          <Field label={tp8('practiceArea')} htmlFor="lib-areas" hint={tp8('practiceAreasHint')}>
            <Input id="lib-areas" value={areaText} onChange={(e) => setAreaText(e.target.value)} list="lib-practice-areas" placeholder={PRACTICE_AREAS[1]} />
          </Field>
          <datalist id="lib-practice-areas">{PRACTICE_AREAS.map((a) => <option key={a} value={a} />)}</datalist>
          <Field label="Tags" htmlFor="lib-tags" hint={tagError ? <span className="text-negative">{tagError}</span> : 'Separate tags with commas.'}>
            <Input id="lib-tags" value={tagText} onChange={(e) => setTagText(e.target.value)} placeholder="m&a, diligence" />
          </Field>
          <label className="flex items-center justify-between gap-4 rounded-md border border-border px-3 py-2.5">
            <span>
              <span className="block text-[13px] font-medium">Publish to workspace</span>
              <span className="block text-xs text-fg-subtle">Everyone in the workspace can find and use this prompt.</span>
            </span>
            <Switch checked={published} onCheckedChange={setPublished} aria-label="Publish to workspace" />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={!valid}>Save prompt</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ImportCsvDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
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
        throw new ApiError(res.status, message || 'Import failed', data);
      }
      return data as { imported: number };
    },
    onSuccess: ({ imported }) => {
      toast.success(`Imported ${imported} ${imported === 1 ? 'prompt' : 'prompts'}`);
      qc.invalidateQueries({ queryKey: ['library'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Import prompts from CSV" description="Add up to 500 prompts at once." className="w-[min(520px,calc(100vw-32px))]">
        <div className="flex flex-col gap-4">
          <div className="rounded-md bg-surface-2 px-3 py-2.5 text-xs leading-relaxed text-fg-muted">
            The file needs a header row with the columns <code className="rounded bg-surface-3 px-1">title</code>, <code className="rounded bg-surface-3 px-1">body</code> and <code className="rounded bg-surface-3 px-1">tags</code>.
          </div>
          <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <button
            type="button"
            onClick={() => input.current?.click()}
            className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-border-strong px-4 py-7 text-center transition-colors hover:bg-surface-2"
          >
            <FileUp className="h-5 w-5 text-fg-subtle" />
            <span className="text-[13px] font-medium">{file ? file.name : 'Choose a CSV file'}</span>
            <span className="text-xs text-fg-subtle">{file ? `${(file.size / 1024).toFixed(1)} KB · click to choose another` : 'Rows beyond 500 are not imported'}</span>
          </button>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button loading={upload.isPending} disabled={!file} onClick={() => upload.mutate()}>Import</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

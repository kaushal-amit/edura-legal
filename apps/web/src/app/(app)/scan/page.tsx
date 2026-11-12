'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Camera, FileText, X } from 'lucide-react';
import { SCAN_MAX_PAGES, type FileDTO, type ThreadSummaryDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe, useProjects } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { prepareScanPage } from '@/components/pwa/scan-images';
import { Badge, Button, Card, EmptyState, Input, Label, Select, Skeleton, Spinner } from '@/components/ui';

interface ScanPageItem { id: string; file: File; preview: string }
interface SavedScan { file: FileDTO; projectId: string | null; threadId: string | null }
type Busy = { stage: 'preparing' | 'uploading'; done: number; total: number } | null;

const NEW_THREAD = '__new_thread__';
const FINAL_STATUSES = ['ready', 'failed'];
function defaultDate(): string {
  return new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function isImage(f: File): boolean {
  return f.type.startsWith('image/') || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(f.name);
}

export default function ScanPage() {
  const t = useTranslations('scan');
  const me = useMe();
  const canScan = me.data !== undefined && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const projects = useProjects(canScan);
  const editable = (projects.data ?? []).filter((p) => p.permission !== 'view');

  const [pages, setPages] = useState<ScanPageItem[]>([]);
  const [title, setTitle] = useState(() => t('defaultTitle', { date: defaultDate() }));
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [saved, setSaved] = useState<SavedScan | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  // Release the preview URLs when leaving the page.
  useEffect(() => () => pagesRef.current.forEach((p) => URL.revokeObjectURL(p.preview)), []);

  // Default to the first project the user can edit; otherwise a new Assist thread.
  const destination = chosen ?? editable[0]?.id ?? NEW_THREAD;

  const status = useQuery({
    queryKey: ['scan-file', saved?.file.id],
    queryFn: () => api.get<FileDTO>(`/files/${saved!.file.id}`),
    enabled: Boolean(saved),
    refetchInterval: (q) => (q.state.data && FINAL_STATUSES.includes(q.state.data.status) ? false : 2000),
  });
  const file = status.data ?? saved?.file;

  function addFiles(list: FileList | null) {
    const picked = Array.from(list ?? []).filter(isImage);
    if (inputRef.current) inputRef.current.value = '';
    if (picked.length === 0) {
      if (list && list.length > 0) toast.error(t('choosePhotos'));
      return;
    }
    const room = SCAN_MAX_PAGES - pages.length;
    if (room <= 0) {
      toast.error(t('maxPages', { count: SCAN_MAX_PAGES }));
      return;
    }
    const taken = picked.slice(0, room);
    if (taken.length < picked.length) toast.message(t('onlyRoom', { count: room }));
    setPages((p) => [...p, ...taken.map((f) => ({ id: crypto.randomUUID(), file: f, preview: URL.createObjectURL(f) }))]);
  }

  function move(index: number, delta: number) {
    setPages((list) => {
      const to = index + delta;
      if (to < 0 || to >= list.length) return list;
      const next = [...list];
      [next[index], next[to]] = [next[to]!, next[index]!];
      return next;
    });
  }

  function remove(index: number) {
    setPages((list) => {
      const gone = list[index];
      if (gone) URL.revokeObjectURL(gone.preview);
      return list.filter((_, i) => i !== index);
    });
  }

  async function save() {
    const cleanTitle = title.trim();
    if (pages.length === 0 || busy) return;
    if (!cleanTitle) {
      toast.error(t('giveTitle'));
      return;
    }
    try {
      const blobs: Blob[] = [];
      setBusy({ stage: 'preparing', done: 0, total: pages.length });
      for (const [i, p] of pages.entries()) {
        blobs.push(await prepareScanPage(p.file));
        setBusy({ stage: 'preparing', done: i + 1, total: pages.length });
      }
      setBusy({ stage: 'uploading', done: 0, total: pages.length });

      let projectId: string | null = null;
      let threadId: string | null = null;
      if (destination === NEW_THREAD) {
        threadId = (await api.post<ThreadSummaryDTO>('/threads', { title: cleanTitle })).id;
      } else {
        projectId = destination;
      }

      const form = new FormData();
      form.append('title', cleanTitle);
      if (projectId) form.append('projectId', projectId);
      if (threadId) form.append('threadId', threadId);
      blobs.forEach((blob, i) => form.append('pages', blob, `page-${String(i + 1).padStart(2, '0')}.jpg`));
      const res = await fetch(api.url('/scans'), { method: 'POST', credentials: 'include', body: form }).catch((e: unknown) => e as Error);
      const body = res instanceof Response ? await res.json().catch(() => null) as (FileDTO & { message?: never }) | { message?: string } | null : null;
      if (!(res instanceof Response) || !res.ok) {
        // Don't leave an empty Assist thread behind when the scan did not save.
        if (destination === NEW_THREAD && threadId) await api.del(`/threads/${threadId}`).catch(() => undefined);
        if (!(res instanceof Response)) throw res;
        throw new Error(body && 'message' in body && body.message ? body.message : t('saveFailed'));
      }

      pages.forEach((p) => URL.revokeObjectURL(p.preview));
      setPages([]);
      setSaved({ file: body as FileDTO, projectId, threadId });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const openHref = saved?.projectId ? `/vault/${saved.projectId}` : saved?.threadId ? `/t/${saved.threadId}` : '/';
  const askHref = saved?.projectId ? `/vault/${saved.projectId}?tab=ask` : saved?.threadId ? `/t/${saved.threadId}` : '/';
  const buttonLink = 'inline-flex h-9 items-center gap-2 rounded-[var(--radius)] px-3.5 text-sm font-medium transition-colors';

  if (me.isLoading) {
    return <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-8"><Skeleton className="h-8 w-40" /><Skeleton className="mt-4 h-40 w-full" /></div>;
  }
  if (!canScan) {
    return (
      <div className="px-4 py-10 sm:px-8">
        <EmptyState title={t('needsEdit')} description={t('needsEditDesc')} />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pb-8 pt-6 sm:px-8 sm:pt-8">
      <header>
        <h1 className="font-display text-[28px] leading-tight">{t('title')}</h1>
        <p className="mt-1 text-sm text-fg-muted">{t('subtitle')}</p>
      </header>

      {saved && file ? (
        <Card className="flex flex-col gap-4 p-4 sm:p-5" aria-live="polite">
          <div className="flex items-start gap-3">
            <FileText className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium" title={file.name}>{file.name}</div>
              <div className="text-xs text-fg-muted">
                {file.pageCount ? t('pageCount', { count: file.pageCount }) : t('scannedPdf')}
              </div>
            </div>
            <Badge tone={file.status === 'ready' ? 'accent' : 'neutral'}>
              {file.status !== 'ready' && file.status !== 'failed' && <Spinner className="mr-1 h-3 w-3" />}
              {t('status.' + file.status)}
            </Badge>
          </div>
          {file.status === 'failed' && file.error && <p role="alert" className="text-sm text-negative">{file.error}</p>}
          <div className="flex flex-wrap gap-2">
            <Link href={openHref} className={cn(buttonLink, 'border border-border-strong text-fg hover:bg-surface-2')}>{t('open')}</Link>
            {file.status === 'ready' && (
              <Link href={askHref} className={cn(buttonLink, 'bg-accent text-accent-fg hover:bg-accent-hover')}>{t('askAbout')}</Link>
            )}
          </div>
          <div>
            <Button variant="ghost" onClick={() => setSaved(null)}>{t('scanAnother')}</Button>
          </div>
        </Card>
      ) : (
        <>
          <section aria-labelledby="scan-pages" className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <h2 id="scan-pages" className="sr-only">{t('pages')}</h2>
              <Button onClick={() => inputRef.current?.click()} disabled={busy !== null || pages.length >= SCAN_MAX_PAGES}>
                <Camera className="h-4 w-4" aria-hidden="true" />
                {pages.length ? t('addPages') : t('takePhotos')}
              </Button>
              <input
                ref={inputRef}
                type="file"
                accept="image/*"
                capture="environment"
                multiple
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => addFiles(e.target.files)}
              />
              <span className="text-sm text-fg-muted">
                {pages.length === 0 ? t('upTo', { max: SCAN_MAX_PAGES }) : t('nOfMax', { count: pages.length, max: SCAN_MAX_PAGES })}
              </span>
            </div>

            {pages.length === 0 ? (
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong bg-surface px-6 py-10 text-center text-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
              >
                <Camera className="h-6 w-6" aria-hidden="true" />
                <span>{t('photographHint')}</span>
              </button>
            ) : (
              <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-label={t('scannedPagesInOrder')}>
                {pages.map((p, i) => (
                  <li key={p.id} className="flex flex-col gap-2">
                    <div className="relative aspect-[3/4] overflow-hidden rounded-md border border-border bg-surface-2">
                      {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */}
                      <img src={p.preview} alt={t('pageN', { n: i + 1 })} className="h-full w-full object-cover" />
                      <span className="absolute left-1.5 top-1.5 rounded bg-surface/90 px-1.5 py-0.5 text-[11px] font-semibold text-fg">{i + 1}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1">
                        <Button variant="secondary" size="icon" className="h-10 w-10" aria-label={t('moveEarlier', { n: i + 1 })} disabled={i === 0 || busy !== null} onClick={() => move(i, -1)}>
                          <ArrowUp className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        <Button variant="secondary" size="icon" className="h-10 w-10" aria-label={t('moveLater', { n: i + 1 })} disabled={i === pages.length - 1 || busy !== null} onClick={() => move(i, 1)}>
                          <ArrowDown className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </div>
                      <Button variant="ghost" size="icon" className="h-10 w-10" aria-label={t('removePage', { n: i + 1 })} disabled={busy !== null} onClick={() => remove(i)}>
                        <X className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section aria-labelledby="scan-options" className="flex flex-col gap-4">
            <h2 id="scan-options" className="text-[13px] font-medium text-fg-muted">{t('saveAs')}</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="scan-title">{t('titleLabel')}</Label>
                <Input id="scan-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="scan-destination">{t('destination')}</Label>
                <Select id="scan-destination" className="w-full" value={destination} onChange={(e) => setChosen(e.target.value)}>
                  {editable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  <option value={NEW_THREAD}>{t('newThread')}</option>
                </Select>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-fg-subtle">
              {t('aiNote')}
            </p>
            <div>
              <Button
                size="lg"
                className="w-full sm:w-auto"
                loading={busy !== null}
                disabled={pages.length === 0 || !title.trim() || busy !== null}
                onClick={() => void save()}
              >
                {busy?.stage === 'preparing' ? t('preparing', { done: busy.done, total: busy.total })
                  : busy?.stage === 'uploading' ? t('reading', { count: busy.total })
                    : t('saveScan')}
              </Button>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

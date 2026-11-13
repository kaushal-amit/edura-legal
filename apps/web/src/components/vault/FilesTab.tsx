'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import dynamic from 'next/dynamic';
import { z } from 'zod';
import { useDropzone } from 'react-dropzone';
import { useSearchParams } from 'next/navigation';
import { ChevronRight, Copy, Download, Folder, FolderUp, Scale, FolderPlus, Search, Trash2, UploadCloud } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { PROJECT_FILES_PAGE_DEFAULT, type ProjectControlsDTO, type ProjectFilesPageDTO } from '@edura/shared';
import { SUPPORTED_EXTENSIONS, type FileDTO, type FileStatus, type FolderDTO } from '@edura/shared';
import { ActionBar, Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Input, Notice, OverflowActions, SkeletonRows, Spinner, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow, type ActionItem } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { cn, formatBytes } from '@/lib/utils';
import { FileIcon, FileStatusBadge, errMsg, timeAgo } from './shared';
import { useEventStream } from './useEventStream';
import { useStartCiteCheck } from '@/components/citator/CiteCheckButton';
import { confirmAsync } from '@/components/common/confirm';

// Phase 10: the drawer opens on a click, so it loads on demand.
const FileDrawer = dynamic(() => import('./FileDrawer').then((m) => m.FileDrawer));
const UploadNextSteps = dynamic(() => import('@/components/next-steps/NextSteps').then((m) => m.UploadNextSteps)); // Phase 14 — F1

/** Above this many files the table renders only the rows in view. */
const VIRTUAL_FROM = 100;
const ROW_H = 44;

const EXT_SET = new Set<string>(SUPPORTED_EXTENSIONS);
const extOf = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

export function FilesTab({ projectId, canEdit, onNextStep }: {
  projectId: string; canEdit: boolean;
  /** Phase 14 — F1: next steps after an upload (switch to the Ask tab, or open a new grid on these files). */
  onNextStep?: (step: 'ask' | 'grid', fileIds: string[]) => void;
}) {
  const qc = useQueryClient();
  const [folderId, setFolderId] = useState<string | null>(null);
  const [q, setQ] = useState('');
  // `?file=<id>` (e.g. from /files/<id> links) opens that file's drawer.
  const urlParams = useSearchParams();
  const [openFile, setOpenFile] = useState<string | null>(() => urlParams.get('file'));
  // Follow later changes too (e.g. a Ctrl+K search result for another file in the same project).
  const fileParam = urlParams.get('file');
  useEffect(() => { if (fileParam) setOpenFile(fileParam); }, [fileParam]);
  const [folderDialog, setFolderDialog] = useState(false);
  const [uploading, setUploading] = useState(0);
  // Phase 14 — F1: files uploaded in this visit; once they are processed, next steps are suggested.
  const [recent, setRecent] = useState<string[]>([]);
  const citeCheck = useStartCiteCheck();
  // Phase 7 — C: folder upload (keeps the structure), duplicate, and per-project view-only restrictions.
  const tv = useTranslations('vaultP7.files');
  const tn = useTranslations('vaultL2.files');
  const tcm = useTranslations('common');
  const folderInput = useRef<HTMLInputElement>(null);
  const controls = useQuery({ queryKey: ['project-controls', projectId], queryFn: () => api.get<ProjectControlsDTO>(`/projects/${projectId}/controls`) });
  const downloadBlocked = !canEdit && !!controls.data?.restrictViewers;
  // Debounced so the list is not refetched on every keystroke.
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSearch(q.trim()), 200);
    return () => clearTimeout(timer);
  }, [q]);

  const folders = useQuery({ queryKey: ['folders', projectId], queryFn: () => api.get<FolderDTO[]>(`/projects/${projectId}/folders`) });
  // Phase 11 — J (F12): the list is paged on the server (newest first, search server side); more pages load as the
  // table scrolls near its end.
  const filesKey = ['files', projectId, 'paged', { folderId, q: search }] as const;
  const files = useInfiniteQuery({
    queryKey: filesKey,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ paged: '1', limit: String(PROJECT_FILES_PAGE_DEFAULT) });
      if (!search) p.set('folderId', folderId ?? 'root'); // server-side folder filter, so pages hold only this folder
      if (search) p.set('q', search);
      if (pageParam) p.set('cursor', pageParam);
      // An API from before paging answers with a plain array: treat it as one last page.
      return api.get<ProjectFilesPageDTO | FileDTO[]>(`/projects/${projectId}/files?${p.toString()}`)
        .then((r): ProjectFilesPageDTO => (Array.isArray(r) ? { items: r, nextCursor: null } : r));
    },
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
  });
  const fileList = useMemo(() => files.data?.pages.flatMap((pg) => pg.items) ?? [], [files.data]);
  const recentFiles = useMemo(() => fileList.filter((f) => recent.includes(f.id)), [fileList, recent]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = files;
  const loadMore = useCallback(() => { if (hasNextPage && !isFetchingNextPage) void fetchNextPage(); }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  // Live processing status.
  useEventStream(`/projects/${projectId}/events`, (ev) => {
    if (ev.type !== 'file.status') return;
    const { fileId, status, error } = ev as unknown as { fileId: string; status: FileStatus; error?: string };
    const patch = (f: FileDTO) => (f.id === fileId ? { ...f, status, error: error ?? null } : f);
    // Plain lists (file pickers) and this tab's paged lists share the ['files', projectId] prefix.
    qc.setQueriesData<FileDTO[] | InfiniteData<ProjectFilesPageDTO>>({ queryKey: ['files', projectId] }, (old) =>
      !old ? old : Array.isArray(old) ? old.map(patch) : { ...old, pages: old.pages.map((pg) => ({ ...pg, items: pg.items.map(patch) })) },
    );
    qc.setQueryData<FileDTO>(['file', fileId], (old) => (old ? { ...old, status, error: error ?? null } : old));
    if (status === 'ready' || status === 'failed') {
      // Pick up summary / page count and refresh project counters.
      qc.invalidateQueries({ queryKey: ['files', projectId] });
      qc.invalidateQueries({ queryKey: ['file', fileId] });
      qc.invalidateQueries({ queryKey: ['project', projectId] });
    }
  });

  const onDrop = useCallback(
    async (accepted: File[]) => {
      const ok = accepted.filter((f) => EXT_SET.has(extOf(f.name)));
      const skipped = accepted.length - ok.length;
      if (skipped) toast.warning(tn('skippedUnsupported', { count: skipped }));
      if (!ok.length) return;
      setUploading((n) => n + ok.length);
      // Upload in small batches so a single large file does not block the rest.
      const batches: File[][] = [];
      for (let i = 0; i < ok.length; i += 5) batches.push(ok.slice(i, i + 5));
      let failed = 0;
      for (const batch of batches) {
        try {
          const created = await api.upload<FileDTO[]>(`/projects/${projectId}/files`, batch, folderId ? { folderId } : undefined);
          setRecent((prev) => [...prev, ...created.map((c) => c.id)]);
          qc.setQueryData<InfiniteData<ProjectFilesPageDTO>>(filesKey, (old) => (old?.pages.length
            ? { ...old, pages: old.pages.map((pg, i) => ({ ...pg, items: [...(i === 0 ? created : []), ...pg.items.filter((o) => !created.some((c) => c.id === o.id))] })) }
            : old));
        } catch (e) {
          failed += batch.length;
          toast.error(errMsg(e, tn('uploadFailed')));
        } finally {
          setUploading((n) => n - batch.length);
        }
      }
      qc.invalidateQueries({ queryKey: ['files', projectId] });
      qc.invalidateQueries({ queryKey: ['project', projectId] });
      if (failed < ok.length) toast.success(tn('uploaded', { count: ok.length - failed }));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, folderId, search],
  );
  const { getRootProps, getInputProps, isDragActive, open: openPicker } = useDropzone({ onDrop, noClick: true, noKeyboard: true, multiple: true, disabled: !canEdit });

  const uploadTree = useCallback(async (list: FileList | null) => {
    const all = Array.from(list ?? []);
    if (!all.length) return;
    setUploading((n) => n + all.length);
    let made = 0; let sent = 0; let skipped = 0;
    try {
      for (let i = 0; i < all.length; i += 20) {
        const batch = all.slice(i, i + 20);
        const fd = new FormData();
        batch.forEach((f) => { fd.append('files', f); fd.append('paths', (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name); });
        if (folderId) fd.append('folderId', folderId);
        const r = await fetch(`/api/projects/${projectId}/upload-tree`, { method: 'POST', credentials: 'include', body: fd });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body?.message ?? tn('uploadFailed'));
        made += body.foldersCreated ?? 0; sent += body.files ?? 0; skipped += body.skipped?.length ?? 0;
      }
      toast.success(tv('folderUploaded', { files: sent, folders: made }) + (skipped ? ' ' + tv('folderSkipped', { count: skipped }) : ''));
    } catch (e) {
      toast.error(errMsg(e, tn('uploadFailed')));
    } finally {
      setUploading((n) => n - all.length);
      qc.invalidateQueries({ queryKey: ['files', projectId] });
      qc.invalidateQueries({ queryKey: ['folders', projectId] });
      qc.invalidateQueries({ queryKey: ['project', projectId] });
    }
  }, [projectId, folderId, qc, tv, tn]);
  const duplicate = useMutation({
    mutationFn: (id: string) => api.post<FileDTO>(`/files/${id}/duplicate`, {}),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['files', projectId] }); qc.invalidateQueries({ queryKey: ['project', projectId] }); toast.success(tv('duplicated')); },
    onError: (e) => toast.error(errMsg(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/files/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['files', projectId] });
      qc.invalidateQueries({ queryKey: ['project', projectId] });
      toast.success(tn('movedToRecycle'));
    },
    onError: (e) => toast.error(errMsg(e, tn('deleteFailed'))),
  });

  const allFolders = folders.data ?? [];
  const childFolders = search ? [] : allFolders.filter((f) => (f.parentId ?? null) === folderId);
  const crumbs = useMemo(() => {
    const out: FolderDTO[] = [];
    let cur = allFolders.find((f) => f.id === folderId);
    while (cur) {
      out.unshift(cur);
      const parent = cur.parentId;
      cur = parent ? allFolders.find((f) => f.id === parent) : undefined;
    }
    return out;
  }, [allFolders, folderId]);
  const visibleFiles = useMemo(
    () => fileList.filter((f) => search || (f.folderId ?? null) === folderId),
    [fileList, folderId, search],
  );
  const empty = !files.isLoading && visibleFiles.length === 0 && childFolders.length === 0;

  // Long folders: render only the rows in view (the table keeps its own scroll container).
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtual = visibleFiles.length > VIRTUAL_FROM;
  const scrollMargin = (childFolders.length + 1) * ROW_H;
  const virtualizer = useVirtualizer({
    count: virtual ? visibleFiles.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 12,
    scrollMargin,
  });
  const vItems = virtual ? virtualizer.getVirtualItems() : [];
  const padTop = virtual && vItems.length ? vItems[0]!.start - scrollMargin : 0;
  const padBottom = virtual && vItems.length ? virtualizer.getTotalSize() - (vItems[vItems.length - 1]!.end - scrollMargin) : 0;
  const shownFiles = virtual ? vItems.map((v) => visibleFiles[v.index]!) : visibleFiles;
  // Phase 11 — J (F12): fetch the next page when the rows in view near the end of what is loaded.
  const lastShown = virtual ? (vItems[vItems.length - 1]?.index ?? -1) : visibleFiles.length - 1;
  useEffect(() => {
    if (hasNextPage && lastShown >= visibleFiles.length - 30) loadMore();
  }, [hasNextPage, lastShown, visibleFiles.length, loadMore]);

  const rowActions = (f: FileDTO): ActionItem[] => [
    { id: 'download', label: tn('download'), icon: <Download />, hidden: downloadBlocked, onSelect: () => window.open(api.url(`/files/${f.id}/content`), '_blank') },
    { id: 'duplicate', label: tv('duplicate'), icon: <Copy />, hidden: !canEdit, onSelect: () => duplicate.mutate(f.id) },
    { id: 'cite', label: tn('citeCheck'), icon: <Scale />, hidden: f.status !== 'ready', onSelect: () => citeCheck.start({ sourceKind: 'file', sourceId: f.id }) },
    {
      id: 'delete', label: tcm('delete'), icon: <Trash2 />, danger: true, separatorBefore: true, hidden: !canEdit,
      onSelect: () => { void confirmAsync(tn('confirmRecycle', { name: f.name })).then((ok) => { if (ok) remove.mutate(f.id); }); },
    },
  ];

  return (
    <div {...getRootProps()} className="relative flex min-h-full flex-1 flex-col px-4 py-5 focus:outline-none sm:px-8">
      <input {...getInputProps()} />
      {isDragActive && (
        <div className="anim-fade-in pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-accent bg-accent-soft/80">
          <div className="flex items-center gap-2 text-sm font-medium text-accent"><UploadCloud className="h-5 w-5" />{tn('dropToUpload')}</div>
        </div>
      )}
      {canEdit && (
        <input
          ref={folderInput} type="file" hidden multiple aria-label={tv('uploadFolder')}
          // @ts-expect-error non-standard attribute: pick a whole folder
          webkitdirectory="" directory=""
          onChange={(e) => { void uploadTree(e.target.files); e.target.value = ''; }}
        />
      )}

      {/* Toolbar: search and folder path on the left, upload actions on the right (they collapse into "More"). */}
      <ActionBar
        className="mb-4 flex-none"
        leading={(
          <>
            <div className="relative w-44 shrink-0 sm:w-60">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-subtle" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={tn('search')} className="pl-8" aria-label={tn('search')} />
            </div>
            <nav aria-label={tn('folderPath')} className={cn('min-w-0 items-center gap-0.5 text-ui', crumbs.length ? 'flex' : 'hidden sm:flex')}>
              <button type="button" onClick={() => setFolderId(null)} className={cn('shrink-0 rounded-md px-1.5 py-1 transition-colors hover:bg-surface-2', folderId ? 'text-fg-muted' : 'font-medium text-fg')}>
                {tn('allFiles')}
              </button>
              {crumbs.map((c, i) => (
                <span key={c.id} className="flex min-w-0 items-center gap-0.5">
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                  <button type="button" onClick={() => setFolderId(c.id)} className={cn('max-w-48 truncate rounded-md px-1.5 py-1 transition-colors hover:bg-surface-2', i === crumbs.length - 1 ? 'font-medium text-fg' : 'text-fg-muted')}>
                    {c.name}
                  </button>
                </span>
              ))}
            </nav>
          </>
        )}
        actions={[
          { id: 'upload', label: tn('upload'), icon: <UploadCloud className="h-4 w-4" />, variant: 'primary', hidden: !canEdit, onSelect: openPicker },
          { id: 'folder', label: tn('newFolder'), icon: <FolderPlus className="h-4 w-4" />, hidden: !canEdit, onSelect: () => setFolderDialog(true) },
          { id: 'uploadFolder', label: tv('uploadFolder'), icon: <FolderUp className="h-4 w-4" />, hidden: !canEdit, onSelect: () => folderInput.current?.click() },
        ]}
      />

      {uploading > 0 && (
        <Notice tone="info" icon={<Spinner className="text-info" />} className="mb-3">
          {tn('uploading', { count: uploading })}
        </Notice>
      )}
      {uploading === 0 && onNextStep && recentFiles.length > 0 && recentFiles.every((f) => f.status === 'ready' || f.status === 'failed') && (
        <UploadNextSteps
          projectId={projectId} files={recentFiles}
          onAsk={() => onNextStep('ask', recentFiles.map((f) => f.id))} onGrid={(ids) => onNextStep('grid', ids)}
        />
      )}

      {files.isError ? (
        <ErrorState description={errMsg(files.error)} onRetry={() => files.refetch()} />
      ) : files.isLoading ? (
        <TableContainer><SkeletonRows rows={8} /></TableContainer>
      ) : empty ? (
        search ? (
          <EmptyState icon={<Search />} title={tn('noMatch')} description={tn('noMatchDesc')} />
        ) : (
          <button
            type="button"
            onClick={canEdit ? openPicker : undefined}
            disabled={!canEdit}
            className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border-strong bg-surface px-6 py-16 text-center transition-colors duration-150 enabled:hover:border-accent enabled:hover:bg-accent-soft/40"
          >
            <span className="mb-1 flex h-12 w-12 items-center justify-center rounded-full bg-surface-2 text-fg-muted ring-1 ring-border">
              <UploadCloud className="h-5 w-5" />
            </span>
            <span className="font-display text-xl text-fg">{folderId ? tn('folderEmpty') : tn('addDocuments')}</span>
            <span className="max-w-md text-ui leading-relaxed text-fg-muted">
              {canEdit
                ? tn('dragDrop')
                : tn('viewAccess')}
            </span>
          </button>
        )
      ) : (
        <div ref={scrollRef} className="relative max-h-[70dvh] w-full overflow-auto rounded-lg border border-border bg-surface sm:max-h-[calc(100dvh-var(--topbar-h)-15rem)]">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-4">{tn('colName')}</TableHead>
                <TableHead className="hidden w-48 md:table-cell">{tn('colType')}</TableHead>
                <TableHead numeric className="hidden w-24 sm:table-cell">{tn('colSize')}</TableHead>
                <TableHead className="w-28">{tn('colStatus')}</TableHead>
                <TableHead className="hidden w-36 lg:table-cell">{tn('colAdded')}</TableHead>
                <TableHead className="w-12"><span className="sr-only">{tn('colActions')}</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {childFolders.map((f) => (
                <TableRow key={f.id} interactive onClick={() => setFolderId(f.id)}>
                  <TableCell colSpan={6} className="pl-4">
                    <button type="button" onClick={(e) => { e.stopPropagation(); setFolderId(f.id); }} className="flex w-full min-w-0 items-center gap-2.5 text-left">
                      <Folder className="h-4 w-4 shrink-0 fill-surface-3 text-fg-muted" />
                      <span className="truncate font-medium">{f.name}</span>
                    </button>
                  </TableCell>
                </TableRow>
              ))}
              {padTop > 0 && <tr aria-hidden><td colSpan={6} style={{ height: padTop }} /></tr>}
              {shownFiles.map((f) => (
                <TableRow key={f.id} interactive selected={openFile === f.id} onClick={() => setOpenFile(f.id)}>
                  <TableCell className="pl-4">
                    <button type="button" onClick={(e) => { e.stopPropagation(); setOpenFile(f.id); }} className="flex w-full min-w-0 items-center gap-2.5 text-left" title={f.name}>
                      <FileIcon ext={f.ext} />
                      <span className="truncate">{f.name}</span>
                    </button>
                  </TableCell>
                  <TableCell truncate className="hidden text-fg-muted md:table-cell" title={f.docType ?? undefined}>{f.docType ?? f.ext.toUpperCase()}</TableCell>
                  <TableCell numeric className="hidden text-fg-muted sm:table-cell">{formatBytes(f.sizeBytes)}</TableCell>
                  <TableCell><FileStatusBadge status={f.status} error={f.error} /></TableCell>
                  <TableCell className="hidden truncate text-xs text-fg-subtle lg:table-cell">{timeAgo(f.createdAt)}</TableCell>
                  <TableCell className="pr-2 text-right" onClick={(e) => e.stopPropagation()}>
                    <span className="inline-flex opacity-70 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100">
                      <OverflowActions actions={rowActions(f)} size="icon-sm" label={tn('actionsFor', { name: f.name })} />
                    </span>
                  </TableCell>
                </TableRow>
              ))}
              {padBottom > 0 && <tr aria-hidden><td colSpan={6} style={{ height: padBottom }} /></tr>}
              {isFetchingNextPage && (
                <tr><td colSpan={6} className="py-3 text-center"><Spinner className="inline-block h-4 w-4 text-fg-muted" /></td></tr>
              )}
            </TableBody>
          </Table>
        </div>
      )}

      {openFile && <FileDrawer fileId={openFile} onClose={() => setOpenFile(null)} />}
      {folderDialog && <NewFolderDialog projectId={projectId} parentId={folderId} open onOpenChange={setFolderDialog} />}
    </div>
  );
}

// Same limits as the API's CreateFolderSchema.
const folderSchema = z.object({ name: z.string().trim().min(1).max(200) });

function NewFolderDialog({ projectId, parentId, open, onOpenChange }: { projectId: string; parentId: string | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const tn = useTranslations('vaultL2.files');
  const tcm = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(folderSchema, { defaultValues: { name: '' } });
  const create = useMutation({
    mutationFn: (v: z.output<typeof folderSchema>) => api.post<FolderDTO>(`/projects/${projectId}/folders`, { name: v.name, parentId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['folders', projectId] });
      form.reset();
      onOpenChange(false);
    },
    onError: (e) => form.setError('root', { message: errMsg(e, tn('folderCreateFailed')) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('newFolder')} className="w-[min(420px,calc(100vw-32px))]">
        <Form form={form} onSubmit={(v) => create.mutate(v)} className="space-y-4">
          <FormField form={form} name="name" label={tn('folderName')} required>
            {(f) => <Input autoFocus maxLength={200} placeholder={tn('folderPlaceholder')} {...f} />}
          </FormField>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tcm('cancel')}</Button>
            <SubmitButton form={form} loading={create.isPending}>{tn('create')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

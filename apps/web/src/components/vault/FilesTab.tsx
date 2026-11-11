'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDropzone } from 'react-dropzone';
import { useSearchParams } from 'next/navigation';
import { ChevronRight, Copy, Download, Folder, FolderUp, Scale, FolderPlus, MoreHorizontal, Search, Trash2, UploadCloud } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { ProjectControlsDTO } from '@edura/shared';
import { SUPPORTED_EXTENSIONS, type FileDTO, type FileStatus, type FolderDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, EmptyState, Input, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { cn, formatBytes } from '@/lib/utils';
import { FileDrawer } from './FileDrawer';
import { ErrorNote, Field, FileIcon, FileStatusBadge, Menu, MenuItem, Skeleton, errMsg, timeAgo } from './shared';
import { useEventStream } from './useEventStream';
import { useStartCiteCheck } from '@/components/citator/CiteCheckButton';

const EXT_SET = new Set<string>(SUPPORTED_EXTENSIONS);
const extOf = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

export function FilesTab({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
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
  const citeCheck = useStartCiteCheck();
  // Phase 7 — C: folder upload (keeps the structure), duplicate, and per-project view-only restrictions.
  const tv = useTranslations('vaultP7.files');
  const folderInput = useRef<HTMLInputElement>(null);
  const controls = useQuery({ queryKey: ['project-controls', projectId], queryFn: () => api.get<ProjectControlsDTO>(`/projects/${projectId}/controls`) });
  const downloadBlocked = !canEdit && !!controls.data?.restrictViewers;
  const search = q.trim();

  const folders = useQuery({ queryKey: ['folders', projectId], queryFn: () => api.get<FolderDTO[]>(`/projects/${projectId}/folders`) });
  const filesKey = ['files', projectId, { folderId, q: search }] as const;
  const files = useQuery({
    queryKey: filesKey,
    queryFn: () => {
      const p = new URLSearchParams();
      if (folderId && !search) p.set('folderId', folderId);
      if (search) p.set('q', search);
      const qs = p.toString();
      return api.get<FileDTO[]>(`/projects/${projectId}/files${qs ? '?' + qs : ''}`);
    },
    placeholderData: (prev) => prev,
  });

  // Live processing status.
  useEventStream(`/projects/${projectId}/events`, (ev) => {
    if (ev.type !== 'file.status') return;
    const { fileId, status, error } = ev as unknown as { fileId: string; status: FileStatus; error?: string };
    qc.setQueriesData<FileDTO[]>({ queryKey: ['files', projectId] }, (old) =>
      old?.map((f) => (f.id === fileId ? { ...f, status, error: error ?? null } : f)),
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
      if (skipped) toast.warning(`${skipped} file${skipped === 1 ? '' : 's'} skipped: unsupported type`);
      if (!ok.length) return;
      setUploading((n) => n + ok.length);
      // Upload in small batches so a single large file does not block the rest.
      const batches: File[][] = [];
      for (let i = 0; i < ok.length; i += 5) batches.push(ok.slice(i, i + 5));
      let failed = 0;
      for (const batch of batches) {
        try {
          const created = await api.upload<FileDTO[]>(`/projects/${projectId}/files`, batch, folderId ? { folderId } : undefined);
          qc.setQueryData<FileDTO[]>(filesKey, (old) => [...created, ...(old ?? []).filter((o) => !created.some((c) => c.id === o.id))]);
        } catch (e) {
          failed += batch.length;
          toast.error(errMsg(e, 'Upload failed'));
        } finally {
          setUploading((n) => n - batch.length);
        }
      }
      qc.invalidateQueries({ queryKey: ['files', projectId] });
      qc.invalidateQueries({ queryKey: ['project', projectId] });
      if (failed < ok.length) toast.success(`${ok.length - failed} file${ok.length - failed === 1 ? '' : 's'} uploaded. Processing started.`);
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
        if (!r.ok) throw new Error(body?.message ?? 'Upload failed');
        made += body.foldersCreated ?? 0; sent += body.files ?? 0; skipped += body.skipped?.length ?? 0;
      }
      toast.success(tv('folderUploaded', { files: sent, folders: made }) + (skipped ? ' ' + tv('folderSkipped', { count: skipped }) : ''));
    } catch (e) {
      toast.error(errMsg(e, 'Upload failed'));
    } finally {
      setUploading((n) => n - all.length);
      qc.invalidateQueries({ queryKey: ['files', projectId] });
      qc.invalidateQueries({ queryKey: ['folders', projectId] });
      qc.invalidateQueries({ queryKey: ['project', projectId] });
    }
  }, [projectId, folderId, qc, tv]);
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
      toast.success('File moved to the recycle bin');
    },
    onError: (e) => toast.error(errMsg(e, 'Could not delete the file')),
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
    () => (files.data ?? []).filter((f) => search || (f.folderId ?? null) === folderId),
    [files.data, folderId, search],
  );
  const empty = !files.isLoading && visibleFiles.length === 0 && childFolders.length === 0;

  return (
    <div {...getRootProps()} className="relative flex min-h-full flex-col px-8 py-5 focus:outline-none">
      <input {...getInputProps()} />
      {isDragActive && (
        <div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-accent bg-accent-soft/80">
          <div className="flex items-center gap-2 font-medium text-accent"><UploadCloud className="h-5 w-5" />Drop files to upload</div>
        </div>
      )}

      {/* Toolbar */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <nav aria-label="Folder path" className="flex min-w-0 flex-1 items-center gap-1 text-sm">
          <button type="button" onClick={() => setFolderId(null)} className={cn('rounded px-1.5 py-0.5 hover:bg-surface-2', folderId ? 'text-fg-muted' : 'font-medium text-fg')}>
            All files
          </button>
          {crumbs.map((c, i) => (
            <span key={c.id} className="flex min-w-0 items-center gap-1">
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
              <button type="button" onClick={() => setFolderId(c.id)} className={cn('truncate rounded px-1.5 py-0.5 hover:bg-surface-2', i === crumbs.length - 1 ? 'font-medium text-fg' : 'text-fg-muted')}>
                {c.name}
              </button>
            </span>
          ))}
        </nav>
        <div className="relative w-56">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files" className="pl-8" aria-label="Search files" />
        </div>
        {canEdit && (
          <>
            <Button variant="secondary" onClick={() => setFolderDialog(true)}><FolderPlus className="h-4 w-4" />New folder</Button>
            <input
              ref={folderInput} type="file" hidden multiple aria-label={tv('uploadFolder')}
              // @ts-expect-error non-standard attribute: pick a whole folder
              webkitdirectory="" directory=""
              onChange={(e) => { void uploadTree(e.target.files); e.target.value = ''; }}
            />
            <Button variant="secondary" onClick={() => folderInput.current?.click()}><FolderUp className="h-4 w-4" />{tv('uploadFolder')}</Button>
            <Button onClick={openPicker}><UploadCloud className="h-4 w-4" />Upload</Button>
          </>
        )}
      </div>

      {uploading > 0 && (
        <div className="mb-3 flex items-center gap-2 rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-2 text-sm text-fg-muted">
          <Spinner /> Uploading {uploading} file{uploading === 1 ? '' : 's'}…
        </div>
      )}

      {files.isError ? (
        <ErrorNote error={files.error} onRetry={() => files.refetch()} />
      ) : files.isLoading ? (
        <div className="space-y-2">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
      ) : empty ? (
        search ? (
          <EmptyState icon={<Search className="h-8 w-8" />} title="No files match" description="Try a different search term." />
        ) : (
          <button
            type="button"
            onClick={canEdit ? openPicker : undefined}
            disabled={!canEdit}
            className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed border-border-strong bg-surface px-6 py-16 text-center transition-colors enabled:hover:border-accent enabled:hover:bg-accent-soft/40"
          >
            <UploadCloud className="h-8 w-8 text-fg-subtle" />
            <div className="font-display text-xl">{folderId ? 'This folder is empty' : 'Add documents to this project'}</div>
            <p className="max-w-md text-sm text-fg-muted">
              {canEdit
                ? 'Drag and drop files here, or click to browse. PDF, Word, Excel, PowerPoint, email, text and image files are supported.'
                : 'You have view access to this project.'}
            </p>
          </button>
        )
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="border-b border-border bg-surface-2 text-left text-xs font-medium text-fg-muted">
                <th className="px-4 py-2 font-medium">Name</th>
                <th className="w-36 px-3 py-2 font-medium">Type</th>
                <th className="w-24 px-3 py-2 font-medium">Size</th>
                <th className="w-28 px-3 py-2 font-medium">Status</th>
                <th className="w-32 px-3 py-2 font-medium">Added</th>
                <th className="w-10 px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {childFolders.map((f) => (
                <tr key={f.id} className="border-b border-border last:border-0 hover:bg-surface-2">
                  <td colSpan={6} className="p-0">
                    <button type="button" onClick={() => setFolderId(f.id)} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left">
                      <Folder className="h-4 w-4 shrink-0 text-accent" />
                      <span className="truncate font-medium">{f.name}</span>
                    </button>
                  </td>
                </tr>
              ))}
              {visibleFiles.map((f) => (
                <tr key={f.id} className="group border-b border-border last:border-0 hover:bg-surface-2">
                  <td className="p-0">
                    <button type="button" onClick={() => setOpenFile(f.id)} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left">
                      <FileIcon ext={f.ext} />
                      <span className="truncate">{f.name}</span>
                    </button>
                  </td>
                  <td className="truncate px-3 py-2 text-fg-muted">{f.docType ?? f.ext.toUpperCase()}</td>
                  <td className="px-3 py-2 text-fg-muted">{formatBytes(f.sizeBytes)}</td>
                  <td className="px-3 py-2"><FileStatusBadge status={f.status} error={f.error} /></td>
                  <td className="truncate px-3 py-2 text-fg-muted">{timeAgo(f.createdAt)}</td>
                  <td className="px-2 py-2">
                    <Menu
                      trigger={
                        <button type="button" aria-label={`Actions for ${f.name}`} className="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg">
                          <MoreHorizontal className="h-4 w-4" />
                        </button>
                      }
                    >
                      {!downloadBlocked && <MenuItem icon={<Download />} onSelect={() => window.open(api.url(`/files/${f.id}/content`), '_blank')}>Download</MenuItem>}
                      {canEdit && <MenuItem icon={<Copy />} onSelect={() => duplicate.mutate(f.id)}>{tv('duplicate')}</MenuItem>}
                      {f.status === 'ready' && <MenuItem icon={<Scale />} onSelect={() => citeCheck.start({ sourceKind: 'file', sourceId: f.id })}>Cite check</MenuItem>}
                      {canEdit && (
                        <MenuItem
                          icon={<Trash2 />}
                          danger
                          onSelect={() => {
                            if (window.confirm(`Move "${f.name}" to the recycle bin?`)) remove.mutate(f.id);
                          }}
                        >
                          Delete
                        </MenuItem>
                      )}
                    </Menu>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <FileDrawer fileId={openFile} onClose={() => setOpenFile(null)} />
      <NewFolderDialog projectId={projectId} parentId={folderId} open={folderDialog} onOpenChange={setFolderDialog} />
    </div>
  );
}

function NewFolderDialog({ projectId, parentId, open, onOpenChange }: { projectId: string; parentId: string | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => api.post<FolderDTO>(`/projects/${projectId}/folders`, { name: name.trim(), parentId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['folders', projectId] });
      setName('');
      onOpenChange(false);
    },
    onError: (e) => toast.error(errMsg(e, 'Could not create the folder')),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New folder" className="w-[min(420px,calc(100vw-32px))]">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
          <Field label="Folder name">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="e.g. Supply agreements" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={!name.trim()}>Create</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

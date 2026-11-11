'use client';
// Phase 5 — Assist "Search DMS" source (agent L): search the connected Google Drive or SharePoint / OneDrive live
// (without syncing), pick files and import them into the thread; they are ingested like attachments.
// Self-contained: the Assist prompt box mounts it with a trigger button and an `onImported` callback.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, Search } from 'lucide-react';
import {
  DMS_IMPORT_MAX_FILES, DMS_PROVIDER_LABELS,
  type DmsConnectionDTO, type DmsImportResultDTO, type DmsSearchResultDTO, type FileDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { Button, Checkbox, Input, Popover, PopoverContent, PopoverTrigger, Select, Spinner } from '@/components/ui';

export interface DmsSearchSourceProps {
  /** The thread to import into; when absent, `ensureThread` creates it first. */
  threadId?: string | null;
  ensureThread?: () => Promise<string>;
  /** Called with the imported Vault files (add them to the prompt context). */
  onImported: (files: FileDTO[]) => void;
  /** The trigger (a button). */
  children: React.ReactNode;
}

const size = (n: number | null) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function DmsSearchSource({ threadId, ensureThread, onImported, children }: DmsSearchSourceProps) {
  const [open, setOpen] = useState(false);
  const connections = useQuery({
    queryKey: ['dms', 'connections'], enabled: open,
    queryFn: () => api.get<DmsConnectionDTO[]>('/dms/connections'),
  });
  const usable = useMemo(() => (connections.data ?? []).filter((c) => c.mine && c.status === 'active'), [connections.data]);
  const [connectionId, setConnectionId] = useState('');
  const [q, setQ] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    if (!connectionId && usable[0]) setConnectionId(usable[0].id);
  }, [usable, connectionId]);

  const results = useQuery({
    queryKey: ['dms', 'search', connectionId, submitted], enabled: open && !!connectionId && submitted.length > 0,
    queryFn: () => api.get<DmsSearchResultDTO[]>(`/dms/connections/${connectionId}/search?q=${encodeURIComponent(submitted)}&limit=25`),
    staleTime: 30_000,
  });

  const importFiles = useMutation({
    mutationFn: async () => {
      const id = threadId ?? (await ensureThread!());
      return api.post<DmsImportResultDTO>('/dms/import', { connectionId, threadId: id, ids: picked });
    },
    onSuccess: (r) => {
      if (r.files.length) {
        onImported(r.files);
        toast.success(r.files.length === 1 ? `Imported ${r.files[0]!.name}` : `Imported ${r.files.length} files`);
      }
      for (const s of r.skipped.slice(0, 3)) toast.error(`${s.name}: ${s.reason}`);
      setPicked([]);
      if (r.files.length) setOpen(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const canImport = Boolean(threadId || ensureThread);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length >= DMS_IMPORT_MAX_FILES ? p : [...p, id]));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-[400px] max-w-[calc(100vw-24px)] p-0" side="top">
        <div className="border-b border-border px-3 py-2.5">
          <p className="text-[13px] font-medium">Search your document system</p>
          <p className="text-xs text-fg-subtle">Searches live with your own access. Files you pick are copied into this thread.</p>
        </div>
        {connections.isLoading && <div className="flex justify-center py-6"><Spinner /></div>}
        {connections.isError && <p className="px-3 py-3 text-xs text-negative">{errorMessage(connections.error)}</p>}
        {connections.data && usable.length === 0 && (
          <p className="px-3 py-3 text-xs text-fg-muted">Connect Google Drive or SharePoint / OneDrive in Settings → Document management first.</p>
        )}
        {usable.length > 0 && (
          <>
            <form
              className="flex flex-col gap-2 px-3 py-2.5"
              onSubmit={(e) => { e.preventDefault(); setPicked([]); setSubmitted(q.trim()); }}
            >
              {usable.length > 1 && (
                <Select aria-label="Account" value={connectionId} onChange={(e) => { setConnectionId(e.target.value); setPicked([]); }} className="h-8 text-xs">
                  {usable.map((c) => <option key={c.id} value={c.id}>{DMS_PROVIDER_LABELS[c.provider]} · {c.accountEmail}</option>)}
                </Select>
              )}
              <div className="flex gap-2">
                <Input aria-label="Search terms" placeholder="e.g. share purchase agreement" value={q} onChange={(e) => setQ(e.target.value)} className="h-8 text-sm" autoFocus />
                <Button type="submit" size="sm" variant="outline" disabled={!q.trim()} aria-label="Search"><Search className="h-3.5 w-3.5" /></Button>
              </div>
            </form>
            <div className="max-h-[min(320px,45vh)] overflow-y-auto border-t border-border px-1 py-1">
              {!submitted && <p className="px-2 py-3 text-xs text-fg-subtle">Search by file name or content.</p>}
              {results.isFetching && <div className="flex justify-center py-4"><Spinner /></div>}
              {results.isError && <p className="px-2 py-2 text-xs text-negative">{errorMessage(results.error)}</p>}
              {results.data?.length === 0 && !results.isFetching && <p className="px-2 py-3 text-xs text-fg-muted">No files match.</p>}
              {results.data?.map((r) => (
                <label key={r.id} className={cn('flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-surface-2', !r.importable && 'cursor-not-allowed opacity-55 hover:bg-transparent')}>
                  <Checkbox checked={picked.includes(r.id)} disabled={!r.importable} onCheckedChange={() => toggle(r.id)} className="mt-0.5" aria-label={r.name} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-[13px] font-medium">
                      <span className="truncate">{r.name}</span>
                      {r.webUrl && (
                        <a href={r.webUrl} target="_blank" rel="noreferrer noopener" className="shrink-0 text-fg-subtle hover:text-fg" aria-label={`Open ${r.name} in a new tab`} onClick={(e) => e.stopPropagation()}>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </span>
                    <span className="block truncate text-xs text-fg-subtle">
                      {r.importable ? [r.location, size(r.size), r.modifiedAt ? new Date(r.modifiedAt).toLocaleDateString() : ''].filter(Boolean).join(' · ') : r.reason}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
              <span className="text-xs text-fg-subtle">{picked.length ? `${picked.length} selected (max ${DMS_IMPORT_MAX_FILES})` : 'Pick files to add to this thread'}</span>
              <Button size="sm" disabled={!picked.length || !canImport} loading={importFiles.isPending} onClick={() => importFiles.mutate()}>Add to thread</Button>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FilePlus2, Play, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { ChronologyDetailDTO, ChronologySourceDTO, ProjectDTO } from '@edura/shared';
import { Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Field, Select, Skeleton } from '@/components/ui';
import { FilePicker } from '@/components/vault/FilePicker';
import { FileIcon } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { errText, SourceStatusBadge, when } from './shared';

function AddSourcesDialog({ chronology, open, onOpenChange }: { chronology: ChronologyDetailDTO; open: boolean; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState(chronology.projectId ?? '');
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  const [extract, setExtract] = useState(true);
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });
  const add = useMutation({
    mutationFn: () => api.post<{ added: number; queued: number }>(`/chronologies/${chronology.id}/sources`, {
      ...(all ? { projectId } : { fileIds }), extract,
    }),
    onSuccess: (r) => {
      toast.success(r.added ? `${r.added} source${r.added === 1 ? '' : 's'} added${r.queued ? '; extracting facts…' : ''}` : 'Those files are already sources');
      for (const k of ['chronology-sources', 'chronology']) void qc.invalidateQueries({ queryKey: [k, chronology.id] });
      onOpenChange(false); setFileIds([]); setAll(false);
    },
    onError: (e) => toast.error(errText(e, 'Could not add the sources')),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Add sources" description="Add documents from the Vault. Only processed files can be added." className="w-[min(640px,calc(100vw-32px))]">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <Field label="Vault project" htmlFor="src-project">
            <Select id="src-project" value={projectId} onChange={(e) => { setProjectId(e.target.value); setFileIds([]); }}>
              <option value="">Choose a project…</option>
              {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === chronology.projectId ? ' (this chronology)' : ''}</option>)}
            </Select>
          </Field>
          {projectId && (
            <>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={all} onCheckedChange={(v) => setAll(v === true)} />
                Add every processed file in this project
              </label>
              {!all && <FilePicker projectId={projectId} selected={fileIds} onChange={setFileIds} maxHeight={240} />}
            </>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={extract} onCheckedChange={(v) => setExtract(v === true)} />
            Extract facts from the new files right away
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!projectId || (!all && !fileIds.length)} loading={add.isPending}>Add</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function SourcesTab({ chronology, canEdit, onFilter }: { chronology: ChronologyDetailDTO; canEdit: boolean; onFilter(fileId: string): void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const busy = chronology.status === 'extracting' || chronology.status === 'analyzing';
  const sources = useQuery({
    queryKey: ['chronology-sources', chronology.id],
    queryFn: () => api.get<ChronologySourceDTO[]>(`/chronologies/${chronology.id}/sources`),
    refetchInterval: (q) => (busy || q.state.data?.some((s) => s.fileStatus !== 'ready' && s.fileStatus !== 'failed') ? 4000 : false),
  });
  const extract = useMutation({
    mutationFn: () => api.post<{ queued: number }>(`/chronologies/${chronology.id}/extract`),
    onSuccess: (r) => { toast.success(`Extracting facts from ${r.queued} file${r.queued === 1 ? '' : 's'}…`); void qc.invalidateQueries({ queryKey: ['chronology', chronology.id] }); },
    onError: (e) => toast.error(errText(e, 'Could not start extraction')),
  });
  const remove = useMutation({
    mutationFn: (fileId: string) => api.del(`/chronologies/${chronology.id}/sources/${fileId}`),
    onSuccess: () => { for (const k of ['chronology-sources', 'chronology', 'chronology-facts', 'chronology-inconsistencies']) void qc.invalidateQueries({ queryKey: [k, chronology.id] }); },
    onError: (e) => toast.error(errText(e, 'Could not remove the source')),
  });
  const pending = (sources.data ?? []).filter((s) => s.status === 'pending').length;

  return (
    <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm text-fg-muted">The documents that make up the record. Facts link to the exact passage in each.</p>
        {canEdit && pending > 0 && <Button variant="secondary" onClick={() => extract.mutate()} loading={extract.isPending} disabled={busy}><Play className="h-4 w-4" />Extract {pending} pending</Button>}
        {canEdit && <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" />Add sources</Button>}
      </div>
      {sources.isLoading ? <Skeleton className="h-40 w-full" /> : !sources.data?.length ? (
        <EmptyState title="No sources yet" description="Add documents from the matter's Vault project to start extracting facts." action={canEdit ? <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" />Add sources</Button> : undefined} />
      ) : (
        <Card className="divide-y divide-border">
          {sources.data.map((s) => (
            <div key={s.fileId} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <FileIcon ext={s.ext} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium" title={s.name}>{s.name}</div>
                <div className="text-xs text-fg-muted">
                  {s.fileStatus !== 'ready' ? `File ${s.fileStatus}` : s.status === 'done' ? `${s.factCount} fact${s.factCount === 1 ? '' : 's'} · ${when(s.processedAt)}` : 'Added ' + when(s.createdAt)}
                </div>
                {s.error && <div className="mt-0.5 text-xs text-negative">{s.error}</div>}
              </div>
              <SourceStatusBadge status={s.status} />
              {s.status === 'done' && s.factCount > 0 && <Button size="sm" variant="ghost" onClick={() => onFilter(s.fileId)}>Show facts</Button>}
              {canEdit && (
                <Button size="sm" variant="ghost" aria-label={`Remove ${s.name}`} disabled={s.status === 'extracting'}
                  onClick={() => { if (confirm(`Remove ${s.name}? Facts that only it supports are deleted.`)) remove.mutate(s.fileId); }}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          ))}
        </Card>
      )}
      {open && <AddSourcesDialog chronology={chronology} open={open} onOpenChange={setOpen} />}
    </div>
  );
}

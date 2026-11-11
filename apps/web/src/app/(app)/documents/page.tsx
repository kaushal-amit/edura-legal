'use client';
// Phase 6 — Collaborative editor: the documents list (agent E).
import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FilePlus2, FileText, FileUp, Search } from 'lucide-react';
import type { DocumentDetailDTO, DocumentSummaryDTO } from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe, useProjects } from '@/lib/hooks';

interface MatterOption { id: string; name: string; clientName?: string; projectId?: string | null }
const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

function NewDocumentDialog({ open, onOpenChange }: { open: boolean; onOpenChange(v: boolean): void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [matterId, setMatterId] = useState('');
  const [projectId, setProjectId] = useState('');
  const projects = useProjects(open);
  const matters = useQuery({ queryKey: ['matters', 'for-documents'], queryFn: () => api.get<MatterOption[]>('/matters'), enabled: open, retry: false });
  const matterList = Array.isArray(matters.data) ? matters.data : [];
  const create = useMutation({
    mutationFn: () => api.post<DocumentDetailDTO>('/documents', {
      title: title.trim() || 'Untitled document', ...(matterId ? { matterId } : {}), ...(projectId ? { projectId } : {}),
    }),
    onSuccess: (d) => { void qc.invalidateQueries({ queryKey: ['documents'] }); onOpenChange(false); router.push(`/documents/${d.id}`); },
    onError: (e) => toast.error(err(e, 'Could not create the document')),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New document" description="Link it to a matter or Vault project so the team can open it and cited drafts can use its sources." className="w-[min(560px,calc(100vw-32px))]">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <Field label="Title" htmlFor="doc-title">
            <Input id="doc-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Advice memo" maxLength={300} autoFocus />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Matter (optional)" htmlFor="doc-matter">
              <Select id="doc-matter" value={matterId} onChange={(e) => {
                setMatterId(e.target.value);
                const m = matterList.find((x) => x.id === e.target.value);
                if (m?.projectId && !projectId) setProjectId(m.projectId);
              }} disabled={!matterList.length}>
                <option value="">None</option>
                {matterList.map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
              </Select>
            </Field>
            <Field label="Vault project (optional)" htmlFor="doc-project">
              <Select id="doc-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">None</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={create.isPending}>Create</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function DocumentsPage() {
  const me = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const canCreate = !!me.data && me.data.role !== 'viewer' && me.data.role !== 'guest';
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const list = useQuery({ queryKey: ['documents'], queryFn: () => api.get<DocumentSummaryDTO[]>('/documents') });
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return (list.data ?? []).filter((d) => !n || `${d.title} ${d.matterName ?? ''} ${d.projectName ?? ''} ${d.excerpt}`.toLowerCase().includes(n));
  }, [list.data, q]);

  const importDocx = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/documents/import', { method: 'POST', credentials: 'include', body: fd });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, String((body as { message?: string }).message ?? res.statusText));
      return body as DocumentDetailDTO;
    },
    onSuccess: (d) => { void qc.invalidateQueries({ queryKey: ['documents'] }); toast.success('Imported with tracked changes and comments'); router.push(`/documents/${d.id}`); },
    onError: (e) => toast.error(err(e, 'Could not import the file')),
  });

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title="Documents"
        subtitle="Draft together in real time, with comments, suggestions and version history."
        actions={canCreate ? (
          <div className="flex gap-2">
            <input ref={fileRef} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) importDocx.mutate(f); e.target.value = ''; }} />
            <Button variant="secondary" onClick={() => fileRef.current?.click()} loading={importDocx.isPending}><FileUp className="h-4 w-4" /><span className="hidden sm:inline">Import .docx</span></Button>
            <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" /><span className="hidden sm:inline">New document</span><span className="sm:hidden">New</span></Button>
          </div>
        ) : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {(list.data?.length ?? 0) > 0 && (
          <div className="relative mb-4 w-full max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, matter, project or text" className="pl-8" aria-label="Search documents" />
          </div>
        )}
        {list.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-36 w-full" />)}</div>
        ) : list.isError ? (
          <EmptyState title="Could not load documents" description={list.error instanceof Error ? list.error.message : undefined} action={<Button variant="secondary" onClick={() => list.refetch()}>Retry</Button>} />
        ) : !rows.length ? (
          <EmptyState
            icon={<FileText className="h-8 w-8" />}
            title={list.data?.length ? 'No matching documents' : 'No documents yet'}
            description={list.data?.length ? 'Try a different search.' : 'Create a document or import a Word file. Tracked changes come in as suggestions and Word comments as threads.'}
            action={canCreate && !list.data?.length ? <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" />New document</Button> : undefined}
          />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {rows.map((d) => (
              <li key={d.id}>
                <Link href={`/documents/${d.id}`} className="block h-full rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <Card className="flex h-full flex-col gap-2 p-4 transition-colors hover:bg-surface-2">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="min-w-0 truncate font-display text-lg leading-snug">{d.title}</h2>
                      {d.permission === 'view' && <Badge>View only</Badge>}
                    </div>
                    <p className="line-clamp-2 text-xs text-fg-muted">{d.excerpt || 'Empty document'}</p>
                    <div className="space-y-0.5 text-xs text-fg-muted">
                      {d.matterName && <div className="truncate">Matter: <span className="text-fg">{d.matterName}</span></div>}
                      {d.projectName && <div className="truncate">Project: <span className="text-fg">{d.projectName}</span></div>}
                    </div>
                    <div className="mt-auto flex items-center justify-between text-xs text-fg-muted">
                      <span>{d.ownerName}</span>
                      <span>Updated {when(d.updatedAt)}</span>
                    </div>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <NewDocumentDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

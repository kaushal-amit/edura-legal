'use client';
// Phase 6 — Collaborative editor: the documents list (agent E).
import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { FilePlus2, FileText, FileUp, Search } from 'lucide-react';
import type { DocumentDetailDTO, DocumentSummaryDTO } from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, PageHeader, Select, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe, useProjects } from '@/lib/hooks';

interface MatterOption { id: string; name: string; clientName?: string; projectId?: string | null }
const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

function NewDocumentDialog({ open, onOpenChange }: { open: boolean; onOpenChange(v: boolean): void }) {
  const t = useTranslations('documents.new');
  const tc = useTranslations('common');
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
      title: title.trim() || t('untitled'), ...(matterId ? { matterId } : {}), ...(projectId ? { projectId } : {}),
    }),
    onSuccess: (d) => { void qc.invalidateQueries({ queryKey: ['documents'] }); onOpenChange(false); router.push(`/documents/${d.id}`); },
    onError: (e) => toast.error(err(e, t('createError'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')} className="w-[min(560px,calc(100vw-32px))]">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <Field label={t('titleLabel')} htmlFor="doc-title">
            <Input id="doc-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('titlePlaceholder')} maxLength={300} autoFocus />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('matterOptional')} htmlFor="doc-matter">
              <Select id="doc-matter" value={matterId} onChange={(e) => {
                setMatterId(e.target.value);
                const m = matterList.find((x) => x.id === e.target.value);
                if (m?.projectId && !projectId) setProjectId(m.projectId);
              }} disabled={!matterList.length}>
                <option value="">{t('none')}</option>
                {matterList.map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
              </Select>
            </Field>
            <Field label={t('projectOptional')} htmlFor="doc-project">
              <Select id="doc-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">{t('none')}</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={create.isPending}>{t('create')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function DocumentsPage() {
  const t = useTranslations('documents');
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
    onSuccess: (d) => { void qc.invalidateQueries({ queryKey: ['documents'] }); toast.success(t('imported')); router.push(`/documents/${d.id}`); },
    onError: (e) => toast.error(err(e, t('importError'))),
  });

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={canCreate ? (
          <div className="flex gap-2">
            <input ref={fileRef} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) importDocx.mutate(f); e.target.value = ''; }} />
            <Button variant="secondary" onClick={() => fileRef.current?.click()} loading={importDocx.isPending}><FileUp className="h-4 w-4" /><span className="hidden sm:inline">{t('importDocx')}</span></Button>
            <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" /><span className="hidden sm:inline">{t('newDocument')}</span><span className="sm:hidden">{t('newShort')}</span></Button>
          </div>
        ) : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {(list.data?.length ?? 0) > 0 && (
          <div className="relative mb-4 w-full max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-fg-subtle" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchPlaceholder')} className="pl-8" aria-label={t('searchAria')} />
          </div>
        )}
        {list.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-36 w-full" />)}</div>
        ) : list.isError ? (
          <EmptyState title={t('loadError')} description={list.error instanceof Error ? list.error.message : undefined} action={<Button variant="secondary" onClick={() => list.refetch()}>{t('retry')}</Button>} />
        ) : !rows.length ? (
          <EmptyState
            icon={<FileText className="h-8 w-8" />}
            title={list.data?.length ? t('noMatches') : t('noDocuments')}
            description={list.data?.length ? t('tryDifferentSearch') : t('emptyDescription')}
            action={canCreate && !list.data?.length ? <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" />{t('newDocument')}</Button> : undefined}
          />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {rows.map((d) => (
              <li key={d.id}>
                <Link href={`/documents/${d.id}`} className="block h-full rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <Card className="flex h-full flex-col gap-2 p-4 transition-colors hover:bg-surface-2">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="min-w-0 truncate font-display text-lg leading-snug">{d.title}</h2>
                      {d.permission === 'view' && <Badge>{t('viewOnly')}</Badge>}
                    </div>
                    <p className="line-clamp-2 text-xs text-fg-muted">{d.excerpt || t('emptyDocument')}</p>
                    <div className="space-y-0.5 text-xs text-fg-muted">
                      {d.matterName && <div className="truncate">{t('matterLabel')} <span className="text-fg">{d.matterName}</span></div>}
                      {d.projectName && <div className="truncate">{t('projectLabel')} <span className="text-fg">{d.projectName}</span></div>}
                    </div>
                    <div className="mt-auto flex items-center justify-between text-xs text-fg-muted">
                      <span>{d.ownerName}</span>
                      <span>{t('updated', { date: when(d.updatedAt) })}</span>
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

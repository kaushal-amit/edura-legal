'use client';
// Phase 6 — Collaborative editor: the documents list (agent E).
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { FilePlus2, FileText, FileUp, Search } from 'lucide-react';
import type { DocumentDetailDTO } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Input, PageHeader, Select, SkeletonRows, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { useMe, useProjects } from '@/lib/hooks';
import { documentsQuery } from '@/lib/route-queries';
import { usePrefetchRoute } from '@/lib/prefetch';

interface MatterOption { id: string; name: string; clientName?: string; projectId?: string | null }
const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

// Mirrors CreateDocumentSchema (title up to 300 characters; matter and project optional). An empty title becomes "Untitled".
const newDocSchema = z.object({ title: z.string().trim().max(300), matterId: z.string(), projectId: z.string() });
const newDocDefaults = { title: '', matterId: '', projectId: '' };

function NewDocumentDialog({ open, onOpenChange }: { open: boolean; onOpenChange(v: boolean): void }) {
  const t = useTranslations('documents.new');
  const tc = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const form = useZodForm(newDocSchema, { defaultValues: newDocDefaults });
  useEffect(() => { if (open) form.reset(newDocDefaults); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const projects = useProjects(open);
  const matters = useQuery({ queryKey: ['matters', 'for-documents'], queryFn: () => api.get<MatterOption[]>('/matters'), enabled: open, retry: false });
  const matterList = Array.isArray(matters.data) ? matters.data : [];
  const create = useMutation({
    mutationFn: (v: z.output<typeof newDocSchema>) => api.post<DocumentDetailDTO>('/documents', {
      title: v.title || t('untitled'), ...(v.matterId ? { matterId: v.matterId } : {}), ...(v.projectId ? { projectId: v.projectId } : {}),
    }),
    onSuccess: (d) => { void qc.invalidateQueries({ queryKey: ['documents'] }); onOpenChange(false); router.push(`/documents/${d.id}`); },
    onError: (e) => form.setError('root', { message: err(e, t('createError')) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')} className="w-[min(560px,calc(100vw-32px))]">
        <Form form={form} onSubmit={(v) => create.mutate(v)} className="space-y-4">
          <FormField form={form} name="title" label={t('titleLabel')}>
            {(f) => <Input {...f} placeholder={t('titlePlaceholder')} maxLength={300} autoFocus />}
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField form={form} name="matterId" label={t('matterOptional')}>
              {(f) => (
                <Select className="w-full" {...f} disabled={!matterList.length} onChange={(e) => {
                  void f.onChange(e);
                  const m = matterList.find((x) => x.id === e.target.value);
                  if (m?.projectId && !form.getValues('projectId')) form.setValue('projectId', m.projectId);
                }}>
                  <option value="">{t('none')}</option>
                  {matterList.map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
                </Select>
              )}
            </FormField>
            <FormField form={form} name="projectId" label={t('projectOptional')}>
              {(f) => (
                <Select className="w-full" {...f}>
                  <option value="">{t('none')}</option>
                  {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              )}
            </FormField>
          </div>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={create.isPending}>{t('create')}</SubmitButton>
          </DialogFooter>
        </Form>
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
  const list = useQuery(documentsQuery());
  const { intent } = usePrefetchRoute();
  const dq = useDeferredValue(q);
  const rows = useMemo(() => {
    const n = dq.trim().toLowerCase();
    return (list.data ?? []).filter((d) => !n || `${d.title} ${d.matterName ?? ''} ${d.projectName ?? ''} ${d.excerpt}`.toLowerCase().includes(n));
  }, [list.data, dq]);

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
          <>
            <input ref={fileRef} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) importDocx.mutate(f); e.target.value = ''; }} />
            <Button variant="secondary" onClick={() => fileRef.current?.click()} loading={importDocx.isPending}><FileUp className="h-4 w-4" /><span className="hidden sm:inline">{t('importDocx')}</span></Button>
            <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" /><span className="hidden sm:inline">{t('newDocument')}</span><span className="sm:hidden">{t('newShort')}</span></Button>
          </>
        ) : undefined}
      />
      <div className="min-h-0 flex-1 overflow-auto px-4 py-6 sm:px-8">
        {(list.isLoading || (list.data?.length ?? 0) > 0) && (
          <div className="relative mb-4 w-full max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-fg-subtle" />
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchPlaceholder')} className="pl-8" aria-label={t('searchAria')} />
          </div>
        )}
        {list.isLoading ? (
          <TableContainer><SkeletonRows rows={6} header /></TableContainer>
        ) : list.isError ? (
          <ErrorState title={t('loadError')} description={list.error instanceof Error ? list.error.message : undefined} onRetry={() => list.refetch()} />
        ) : !rows.length ? (
          <EmptyState
            icon={<FileText />}
            title={list.data?.length ? t('noMatches') : t('noDocuments')}
            description={list.data?.length ? t('tryDifferentSearch') : t('emptyDescription')}
            action={canCreate && !list.data?.length ? <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" />{t('newDocument')}</Button> : undefined}
          />
        ) : (
          <TableContainer>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('colTitle')}</TableHead>
                  <TableHead className="hidden md:table-cell">{t('colMatter')}</TableHead>
                  <TableHead className="hidden lg:table-cell">{t('colProject')}</TableHead>
                  <TableHead className="hidden sm:table-cell">{t('colOwner')}</TableHead>
                  <TableHead numeric>{t('colUpdated')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((d) => (
                  <TableRow key={d.id} interactive onClick={() => router.push(`/documents/${d.id}`)} {...intent(`/documents/${d.id}`)}>
                    <TableCell className="max-w-[420px]">
                      <Link href={`/documents/${d.id}`} className="flex min-w-0 items-center gap-2.5 focus:outline-none focus-visible:underline" onClick={(e) => e.stopPropagation()}>
                        <FileText className="h-4 w-4 shrink-0 text-fg-subtle" />
                        <span className="min-w-0">
                          <span className="block truncate font-medium text-fg" title={d.title}>{d.title}</span>
                          <span className="block truncate text-xs text-fg-subtle">{d.excerpt || t('emptyDocument')}</span>
                        </span>
                        {d.permission === 'view' && <Badge className="shrink-0">{t('viewOnly')}</Badge>}
                      </Link>
                    </TableCell>
                    <TableCell truncate title={d.matterName ?? undefined} className="hidden max-w-[200px] md:table-cell">{d.matterName ?? '—'}</TableCell>
                    <TableCell truncate title={d.projectName ?? undefined} className="hidden max-w-[200px] lg:table-cell">{d.projectName ?? '—'}</TableCell>
                    <TableCell className="hidden text-fg-muted sm:table-cell">{d.ownerName}</TableCell>
                    <TableCell numeric className="whitespace-nowrap text-fg-muted">{when(d.updatedAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
      </div>
      {open && <NewDocumentDialog open={open} onOpenChange={setOpen} />}
    </div>
  );
}

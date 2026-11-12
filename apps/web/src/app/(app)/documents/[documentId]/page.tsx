'use client';
// Phase 6 — Collaborative editor: one document (agent E).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Briefcase, Download, FolderOpen, Link2, MoreHorizontal, Share2, Trash2 } from 'lucide-react';
import type { DocumentDetailDTO } from '@edura/shared';
import { Button, EmptyState, ErrorState, Input, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, PageSkeleton } from '@/components/ui';
import { EditorSkeleton } from '@/components/editor/EditorSkeleton';
import { api, ApiError } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { confirmAsync } from '@/components/common/confirm';

// Tiptap, Yjs and Hocuspocus are browser-only and heavy: load them after the page frame, behind an editor-shaped skeleton.
const CollaborativeEditor = dynamic(() => import('@/components/editor/CollaborativeEditor').then((m) => m.CollaborativeEditor), {
  ssr: false, loading: () => <EditorSkeleton />,
});
// Dialogs load (and mount) only when opened.
const ShareDocumentDialog = dynamic(() => import('@/components/editor/DocumentDialogs').then((m) => m.ShareDocumentDialog), { ssr: false });
const LinkDocumentDialog = dynamic(() => import('@/components/editor/DocumentDialogs').then((m) => m.LinkDocumentDialog), { ssr: false });

const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export default function DocumentPage() {
  const t = useTranslations('documents.page');
  const { documentId } = useParams<{ documentId: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const [shareOpen, setShareOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [title, setTitle] = useState('');
  const doc = useQuery({ queryKey: ['document', documentId], queryFn: () => api.get<DocumentDetailDTO>(`/documents/${documentId}`), retry: false });
  useEffect(() => { if (doc.data) setTitle(doc.data.title); }, [doc.data?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  const canEdit = !!doc.data && doc.data.permission !== 'view' && me.data?.role !== 'viewer';
  const canManage = doc.data?.permission === 'owner' || doc.data?.permission === 'admin';

  const rename = useMutation({
    mutationFn: (t: string) => api.patch<DocumentDetailDTO>(`/documents/${documentId}`, { title: t }),
    onSuccess: (d) => { qc.setQueryData(['document', documentId], d); void qc.invalidateQueries({ queryKey: ['documents'] }); },
    onError: (e) => { toast.error(err(e, t('renameError'))); setTitle(doc.data?.title ?? ''); },
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/documents/${documentId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['documents'] }); toast.success(t('deleted')); router.push('/documents'); },
    onError: (e) => toast.error(err(e, t('deleteError'))),
  });

  if (doc.isLoading) return <PageSkeleton variant="editor" />;
  if (doc.isError && !(doc.error instanceof ApiError && (doc.error.status === 404 || doc.error.status === 403))) {
    return <div className="p-4 sm:p-8"><ErrorState description={errorMessage(doc.error)} onRetry={() => void doc.refetch()} /></div>;
  }
  if (doc.isError || !doc.data) {
    return <div className="p-4 sm:p-8"><EmptyState title={t('notFound')} description={t('notFoundDescription')} action={<Button variant="secondary" onClick={() => router.push('/documents')}>{t('backToDocuments')}</Button>} /></div>;
  }
  const d = doc.data;
  const commitTitle = () => { const t = title.trim(); if (t && t !== d.title) rename.mutate(t); else setTitle(d.title); };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 sm:px-4">
        <Link href="/documents" aria-label={t('backToDocuments')} className="rounded-md p-1.5 text-fg-muted hover:bg-surface-2 hover:text-fg"><ArrowLeft className="h-4 w-4" /></Link>
        <div className="min-w-0 flex-1">
          {canEdit ? (
            <Input
              value={title} onChange={(e) => setTitle(e.target.value)} onBlur={commitTitle}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setTitle(d.title); (e.target as HTMLInputElement).blur(); } }}
              maxLength={300} aria-label={t('documentTitle')} className="h-8 truncate border-transparent bg-transparent px-1 font-display text-lg hover:border-border"
            />
          ) : <h1 className="truncate px-1 font-display text-lg">{d.title}</h1>}
          <div className="flex flex-wrap gap-x-3 px-1 text-xs text-fg-muted">
            {d.matterName && <Link href={`/matters/${d.matterId}`} className="inline-flex items-center gap-1 hover:text-fg"><Briefcase className="h-3 w-3" />{d.matterName}</Link>}
            {d.projectName && <Link href={`/vault/${d.projectId}`} className="inline-flex items-center gap-1 hover:text-fg"><FolderOpen className="h-3 w-3" />{d.projectName}</Link>}
            <span>{t('owner', { name: d.ownerName })}</span>
          </div>
        </div>
        <Button variant="secondary" size="sm" onClick={() => { window.location.href = api.url(`/documents/${d.id}/export`); }}>
          <Download className="h-3.5 w-3.5" /> {t('word')}
        </Button>
        {canManage && <Button size="sm" onClick={() => setShareOpen(true)}><Share2 className="h-3.5 w-3.5" /> {t('share')}</Button>}
        {canManage && (
          <Menu>
            <MenuTrigger asChild><Button size="icon" variant="ghost" aria-label={t('more')}><MoreHorizontal className="h-4 w-4" /></Button></MenuTrigger>
            <MenuContent align="end" className="w-56">
              <MenuItem onSelect={() => setLinkOpen(true)}><Link2 className="h-4 w-4" /> {t('matterAndProject')}</MenuItem>
              <MenuItem asChild><a href={api.url(`/documents/${d.id}/export?comments=0`)}><Download className="h-4 w-4" /> {t('wordWithoutComments')}</a></MenuItem>
              <MenuSeparator />
              <MenuItem danger onSelect={() => { void confirmAsync(t('confirmDelete', { title: d.title })).then((ok) => { if (ok) remove.mutate(); }); }}><Trash2 className="h-4 w-4" /> {t('deleteDocument')}</MenuItem>
            </MenuContent>
          </Menu>
        )}
      </header>
      <CollaborativeEditor doc={d} meId={me.data?.user.id ?? null} />
      {canManage && shareOpen && <ShareDocumentDialog doc={d} open={shareOpen} onOpenChange={setShareOpen} />}
      {canManage && linkOpen && <LinkDocumentDialog doc={d} open={linkOpen} onOpenChange={setLinkOpen} />}
    </div>
  );
}

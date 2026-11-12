'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import { toast } from 'sonner';
import { History, RotateCcw, Save } from 'lucide-react';
import type { DocumentSnapshotDetailDTO, DocumentSnapshotDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, DialogFooter, EmptyState, Input, Skeleton, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { Citation, SuggestionDelete, SuggestionInsert } from './extensions';
import { confirmAsync } from '@/components/common/confirm';

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

function Preview({ snapshot }: { snapshot: DocumentSnapshotDetailDTO }) {
  const t = useTranslations('editor.history');
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: [StarterKit, Underline, Highlight, SuggestionInsert, SuggestionDelete, Citation],
    content: snapshot.content as never,
    editorProps: { attributes: { class: 'prose-edura collab-doc', 'aria-label': t('versionPreview') } },
  }, [snapshot.id]);
  return <EditorContent editor={editor} />;
}

/** Versions: save a named snapshot, preview one, restore it as a new version. */
export function HistoryPanel({ documentId, canEdit, beforeSnapshot, onChanged }: {
  documentId: string; canEdit: boolean; beforeSnapshot(): Promise<void>; onChanged(): void;
}) {
  const t = useTranslations('editor.history');
  const qc = useQueryClient();
  const [label, setLabel] = useState('');
  const [previewId, setPreviewId] = useState<string | null>(null);
  const list = useQuery({ queryKey: ['document-snapshots', documentId], queryFn: () => api.get<DocumentSnapshotDTO[]>(`/documents/${documentId}/snapshots`) });
  const preview = useQuery({
    queryKey: ['document-snapshot', documentId, previewId],
    queryFn: () => api.get<DocumentSnapshotDetailDTO>(`/documents/${documentId}/snapshots/${previewId}`),
    enabled: !!previewId,
  });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['document-snapshots', documentId] }); onChanged(); };

  const save = useMutation({
    mutationFn: async () => { await beforeSnapshot(); return api.post<DocumentSnapshotDTO>(`/documents/${documentId}/snapshots`, { label: label.trim() }); },
    onSuccess: () => { setLabel(''); refresh(); toast.success(t('saved')); },
    onError: (e) => toast.error(err(e, t('saveError'))),
  });
  const restore = useMutation({
    mutationFn: async (id: string) => { await beforeSnapshot(); return api.post(`/documents/${documentId}/snapshots/${id}/restore`); },
    onSuccess: () => { setPreviewId(null); refresh(); void qc.invalidateQueries({ queryKey: ['document', documentId] }); toast.success(t('restored')); },
    onError: (e) => toast.error(err(e, t('restoreError'))),
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {canEdit && (
        <form method="post" className="flex gap-2 border-b border-border p-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('namePlaceholder')} maxLength={200} aria-label={t('versionName')} />
          <Button type="submit" size="sm" loading={save.isPending}><Save className="h-3.5 w-3.5" /> {t('save')}</Button>
        </form>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {list.isLoading ? <Skeleton className="h-24 w-full" /> : !list.data?.length ? (
          <EmptyState icon={<History />} title={t('emptyTitle')} description={t('emptyDescription')} />
        ) : (
          <ol className="space-y-1.5">
            {list.data.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => setPreviewId(s.id)} className="w-full rounded-lg border border-border bg-surface p-2.5 text-left text-ui transition-colors hover:border-border-strong hover:bg-surface-2">
                  <div className="truncate font-medium">{s.label || t('versionN', { n: s.version })}</div>
                  <div className="text-2xs text-fg-muted">{when(s.createdAt)}{s.createdByName ? ` · ${s.createdByName}` : ''} · v{s.version}</div>
                </button>
              </li>
            ))}
          </ol>
        )}
      </div>
      <Dialog open={!!previewId} onOpenChange={(v) => { if (!v) setPreviewId(null); }}>
        <DialogContent title={preview.data?.label || t('versionPreview')} description={preview.data ? (preview.data.createdByName ? t('savedByOn', { date: when(preview.data.createdAt), name: preview.data.createdByName }) : t('savedOn', { date: when(preview.data.createdAt) })) : undefined} className="w-[min(860px,calc(100vw-32px))]">
          <div className="max-h-[60vh] overflow-auto rounded-md border border-border bg-surface p-6">
            {preview.isLoading ? <Spinner /> : preview.data ? <Preview snapshot={preview.data} /> : null}
          </div>
          <DialogFooter className="mt-4">
            <Button variant="ghost" onClick={() => setPreviewId(null)}>{t('close')}</Button>
            {canEdit && previewId && (
              <Button onClick={() => { void confirmAsync(t('confirmRestore')).then((ok) => { if (ok) restore.mutate(previewId); }); }} loading={restore.isPending}>
                <RotateCcw className="h-4 w-4" /> {t('restore')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

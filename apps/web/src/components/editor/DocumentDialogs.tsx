'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { DocumentDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Field, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { useProjects } from '@/lib/hooks';
import { ShareDialogP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P

const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** Phase 8 — P: the shared picker (person, group or everyone in the workspace). */
export function ShareDocumentDialog({ doc, open, onOpenChange }: { doc: DocumentDetailDTO; open: boolean; onOpenChange(v: boolean): void }) {
  const t = useTranslations('editor.dialogs');
  const qc = useQueryClient();
  return (
    <ShareDialogP8 resourceType="document" resourceId={doc.id} title={doc.title} open={open} onOpenChange={onOpenChange}
      onChanged={() => void qc.invalidateQueries({ queryKey: ['document', doc.id] })}
      note={<p className="mb-3 text-xs text-fg-muted">{t('shareNote')}</p>} />
  );
}

interface MatterOption { id: string; name: string; clientName?: string }

/** Link the document to a matter and / or Vault project (owner only). */
export function LinkDocumentDialog({ doc, open, onOpenChange }: { doc: DocumentDetailDTO; open: boolean; onOpenChange(v: boolean): void }) {
  const t = useTranslations('editor.dialogs');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [matterId, setMatterId] = useState(doc.matterId ?? '');
  const [projectId, setProjectId] = useState(doc.projectId ?? '');
  useEffect(() => { if (open) { setMatterId(doc.matterId ?? ''); setProjectId(doc.projectId ?? ''); } }, [open, doc.matterId, doc.projectId]);
  const projects = useProjects(open);
  const matters = useQuery({ queryKey: ['matters', 'for-documents'], queryFn: () => api.get<MatterOption[]>('/matters'), enabled: open, retry: false });
  const save = useMutation({
    mutationFn: () => api.patch(`/documents/${doc.id}`, { matterId: matterId || null, projectId: projectId || null }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['document', doc.id] }); void qc.invalidateQueries({ queryKey: ['documents'] }); onOpenChange(false); toast.success(t('linksUpdated')); },
    onError: (e) => toast.error(err(e, t('linksError'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('linkTitle')} description={t('linkDescription')} className="w-[min(520px,calc(100vw-32px))]">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field label={t('matter')} htmlFor="doc-link-matter">
            <Select className="w-full" id="doc-link-matter" value={matterId} onChange={(e) => setMatterId(e.target.value)}>
              <option value="">{t('none')}</option>
              {(Array.isArray(matters.data) ? matters.data : []).map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
            </Select>
          </Field>
          <Field label={t('vaultProject')} htmlFor="doc-link-project" hint={t('vaultProjectHint')}>
            <Select className="w-full" id="doc-link-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">{t('none')}</option>
              {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={save.isPending}>{tc('save')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

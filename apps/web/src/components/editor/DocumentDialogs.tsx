'use client';
import { useEffect } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { DocumentDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Select } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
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

const linkSchema = z.object({ matterId: z.string(), projectId: z.string() });

/** Link the document to a matter and / or Vault project (owner only). */
export function LinkDocumentDialog({ doc, open, onOpenChange }: { doc: DocumentDetailDTO; open: boolean; onOpenChange(v: boolean): void }) {
  const t = useTranslations('editor.dialogs');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(linkSchema, { defaultValues: { matterId: doc.matterId ?? '', projectId: doc.projectId ?? '' } });
  useEffect(() => { if (open) form.reset({ matterId: doc.matterId ?? '', projectId: doc.projectId ?? '' }); }, [open, doc.matterId, doc.projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  const projects = useProjects(open);
  const matters = useQuery({ queryKey: ['matters', 'for-documents'], queryFn: () => api.get<MatterOption[]>('/matters'), enabled: open, retry: false });
  const save = useMutation({
    mutationFn: (v: z.output<typeof linkSchema>) => api.patch(`/documents/${doc.id}`, { matterId: v.matterId || null, projectId: v.projectId || null }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['document', doc.id] }); void qc.invalidateQueries({ queryKey: ['documents'] }); onOpenChange(false); toast.success(t('linksUpdated')); },
    onError: (e) => form.setError('root', { message: err(e, t('linksError')) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('linkTitle')} description={t('linkDescription')} className="w-[min(520px,calc(100vw-32px))]">
        <Form form={form} onSubmit={(v) => save.mutate(v)} className="space-y-4">
          <FormField form={form} name="matterId" label={t('matter')}>
            {(f) => (
              <Select className="w-full" {...f}>
                <option value="">{t('none')}</option>
                {(Array.isArray(matters.data) ? matters.data : []).map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
              </Select>
            )}
          </FormField>
          <FormField form={form} name="projectId" label={t('vaultProject')} hint={t('vaultProjectHint')}>
            {(f) => (
              <Select className="w-full" {...f}>
                <option value="">{t('none')}</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            )}
          </FormField>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{tc('save')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

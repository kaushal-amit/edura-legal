'use client';
import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type { ChronologyDetailDTO, ProjectDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Field, Input, Select, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { FilePicker, useProjectFiles } from '@/components/vault/FilePicker';
import { api } from '@/lib/api';
import { errText } from './shared';

interface MatterOption { id: string; name: string; clientName?: string; projectId?: string | null }

// Same limits as the API (CreateChronologySchema).
const schema = z.object({
  name: z.string().trim().min(1).max(200),
  perspective: z.string().max(4000),
  description: z.string().max(4000),
  matterId: z.string(),
  projectId: z.string(),
  fileIds: z.array(z.string()),
});
const defaults = { name: '', perspective: '', description: '', matterId: '', projectId: '', fileIds: [] as string[] };

/** Name, perspective, matter / Vault project, and the files that make up the record. */
export function NewChronologyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const t = useTranslations('chronologies.newDialog');
  const tc = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const form = useZodForm(schema, { defaultValues: defaults });
  const [matterId, projectId, fileIds] = form.watch(['matterId', 'projectId', 'fileIds']);

  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });
  const matters = useQuery({
    queryKey: ['matters', 'for-chronologies'],
    queryFn: () => api.get<MatterOption[]>('/matters'),
    enabled: open, retry: false,
  });
  const matterList = Array.isArray(matters.data) ? matters.data : [];

  // Picking a matter selects its Vault project; changing the project clears the chosen files.
  useEffect(() => {
    const m = matterList.find((x) => x.id === matterId);
    if (m?.projectId && !projectId) form.setValue('projectId', m.projectId, { shouldDirty: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matterId]);
  // Phase 14 — F1: choosing a project selects all of its processed documents (a walkthrough created an empty
  // chronology because nothing was selected); the user can still untick some.
  const projectFiles = useProjectFiles(open && projectId ? projectId : null);
  const seededFor = useRef<string | null>(null);
  useEffect(() => {
    if (!projectId) { seededFor.current = null; form.setValue('fileIds', []); return; }
    if (seededFor.current === projectId || !projectFiles.data) return;
    seededFor.current = projectId;
    form.setValue('fileIds', projectFiles.data.filter((f) => f.status === 'ready').map((f) => f.id), { shouldDirty: true });
  }, [projectId, projectFiles.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.post<ChronologyDetailDTO>('/chronologies', {
      name: v.name, description: v.description, perspective: v.perspective,
      ...(v.matterId ? { matterId: v.matterId } : {}), ...(v.projectId ? { projectId: v.projectId } : {}),
      ...(v.fileIds.length ? { fileIds: v.fileIds } : {}),
    }),
    onSuccess: (c, v) => {
      void qc.invalidateQueries({ queryKey: ['chronologies'] });
      toast.success(v.fileIds.length ? t('extracting', { count: v.fileIds.length }) : t('created'));
      onOpenChange(false); form.reset(defaults);
      router.push(`/chronologies/${c.id}`);
    },
    onError: (e) => form.setError('root', { message: errText(e, t('createError')) }),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(defaults); }}>
      <DialogContent title={t('title')} description={t('description')} className="w-[min(640px,calc(100vw-32px))]">
        <Form form={form} className="space-y-4" onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)}>
          <FormField form={form} name="name" label={t('name')} required>
            {(f) => <Input placeholder={t('namePlaceholder')} maxLength={200} autoFocus {...f} />}
          </FormField>
          <FormField form={form} name="perspective" label={t('perspective')} hint={t('perspectiveHint')}>
            {(f) => <Textarea rows={2} maxLength={4000} placeholder={t('perspectivePlaceholder')} {...f} />}
          </FormField>
          <FormField form={form} name="description" label={t('descriptionLabel')}>
            {(f) => <Input maxLength={4000} {...f} />}
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField form={form} name="matterId" label={t('matter')}>
              {(f) => (
                <Select {...f} disabled={!matterList.length}>
                  <option value="">{t('none')}</option>
                  {matterList.map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
                </Select>
              )}
            </FormField>
            <FormField form={form} name="projectId" label={t('vaultProject')}>
              {(f) => (
                <Select {...f}>
                  <option value="">{t('none')}</option>
                  {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              )}
            </FormField>
          </div>
          {projectId ? (
            <Field label={fileIds.length ? t('documentsSelected', { count: fileIds.length }) : t('documents')} hint={t('documentsHint')}>
              <FilePicker projectId={projectId} selected={fileIds} onChange={(ids) => form.setValue('fileIds', ids, { shouldDirty: true })} maxHeight={220} />
            </Field>
          ) : (
            <p className="text-xs text-fg-muted">{t('chooseProject')}</p>
          )}
          <FormRootError form={form} />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={create.isPending}>{fileIds.length ? t('createExtract') : t('create')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

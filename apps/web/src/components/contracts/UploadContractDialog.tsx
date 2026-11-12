'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, UploadCloud, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type { ContractDetailDTO, PlaybookDTO, ProjectDTO } from '@edura/shared';
import { Button, Checkbox, Dialog, DialogContent, Select } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn, formatBytes } from '@/lib/utils';

const ACCEPT = '.pdf,.docx,.doc,.txt,.md,.rtf,.html';

// The file is checked on submit (with a translated message) because a zod custom message would bypass the error map.
const schema = z.object({
  file: z.custom<File>((v) => typeof File !== 'undefined' && v instanceof File).optional(),
  playbookId: z.string(),
  projectId: z.string(),
  matterId: z.string(),
  autoReview: z.boolean(),
});

/** Upload a contract: file + optional playbook (auto-detected when left blank), project/matter, start review. */
export function UploadContractDialog({ open, onOpenChange, defaultMatterId }: { open: boolean; onOpenChange: (v: boolean) => void; defaultMatterId?: string }) {
  const t = useTranslations('contracts.uploadDialog');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const router = useRouter();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const form = useZodForm(schema, { defaultValues: { playbookId: '', projectId: '', matterId: defaultMatterId ?? '', autoReview: true } });

  const playbooks = useQuery({ queryKey: ['playbooks'], queryFn: () => api.get<PlaybookDTO[]>('/playbooks'), enabled: open });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });
  const matters = useQuery({
    queryKey: ['matters', 'for-contracts'],
    queryFn: () => api.get<Array<{ id: string; name: string; clientName?: string }>>('/matters'),
    enabled: open, retry: false,
  });

  const reset = () => form.reset({ playbookId: '', projectId: '', matterId: defaultMatterId ?? '', autoReview: true });

  const upload = useMutation({
    mutationFn: (v: z.output<typeof schema> & { file: File }) => api.upload<ContractDetailDTO>('/contracts', [v.file], {
      ...(v.playbookId ? { playbookId: v.playbookId } : {}), ...(v.projectId ? { projectId: v.projectId } : {}), ...(v.matterId ? { matterId: v.matterId } : {}),
      autoReview: v.autoReview ? 'true' : 'false',
    }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ['contracts'] });
      toast.success(c.status === 'reviewing' ? t('uploadedReviewing', { playbook: c.playbookName ?? t('thePlaybook') }) : t('uploaded'));
      onOpenChange(false); reset();
      router.push(`/contracts/${c.id}`);
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}>
      <DialogContent title={t('title')} description={t('description')}>
        <Form form={form} onSubmit={(v) => {
          if (!v.file) { form.setError('file', { type: 'required', message: tv('required') }); return; }
          return upload.mutateAsync({ ...v, file: v.file }).catch(() => undefined);
        }} className="space-y-4">
          <FormField form={form} name="file" label={t('fileLabel')} required
            render={({ value, setValue, invalid, id }) => (
              <>
                {value ? (
                  <div className="flex items-center gap-3 rounded-md border border-border bg-surface-2 px-3 py-2.5">
                    <FileUp className="h-4 w-4 shrink-0 text-accent" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{value.name}</div>
                      <div className="text-xs text-fg-muted">{formatBytes(value.size)}</div>
                    </div>
                    <Button type="button" variant="ghost" size="icon" aria-label={t('removeFile')} onClick={() => form.resetField('file')}><X className="h-4 w-4" /></Button>
                  </div>
                ) : (
                  <button
                    id={id}
                    type="button"
                    aria-invalid={invalid || undefined}
                    onClick={() => input.current?.click()}
                    onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
                    onDragLeave={() => setDrag(false)}
                    onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files?.[0]; if (f) setValue(f); }}
                    className={cn('flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                      invalid ? 'border-negative' : drag ? 'border-accent bg-accent-soft' : 'border-border-strong hover:bg-surface-2')}
                  >
                    <UploadCloud className="h-6 w-6 text-fg-subtle" />
                    <span className="text-sm font-medium">{t('dropHere')}</span>
                    <span className="text-xs text-fg-muted">{t('fileTypes')}</span>
                  </button>
                )}
                <input ref={input} type="file" accept={ACCEPT} className="hidden" tabIndex={-1} aria-hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) setValue(f); e.target.value = ''; }} />
              </>
            )}
          />

          <FormField form={form} name="playbookId" label={t('playbook')} hint={t('playbookHint')}>
            {(f) => (
              <Select {...f}>
                <option value="">{t('autoDetect')}</option>
                {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{t('playbookOption', { name: p.name, count: p.ruleCount })}</option>)}
              </Select>
            )}
          </FormField>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField form={form} name="projectId" label={t('projectLabel')}>
              {(f) => (
                <Select {...f}>
                  <option value="">{t('none')}</option>
                  {(projects.data ?? []).filter((p) => p.permission !== 'view').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              )}
            </FormField>
            <FormField form={form} name="matterId" label={t('matterLabel')}>
              {(f) => (
                <Select {...f} disabled={!Array.isArray(matters.data) || !matters.data.length}>
                  <option value="">{t('none')}</option>
                  {(Array.isArray(matters.data) ? matters.data : []).map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
                </Select>
              )}
            </FormField>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={form.watch('autoReview')} onCheckedChange={(v) => form.setValue('autoReview', v === true, { shouldDirty: true })} aria-label={t('startReview')} />
            {t('startReview')}
          </label>
          <FormRootError form={form} />
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={upload.isPending}>{t('upload')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

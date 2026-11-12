'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo } from 'react';
import { z } from 'zod';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { SUPPORTED_EXTENSIONS, type ProjectDTO, type WorkflowDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Select, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { FilePicker } from '@/components/vault/FilePicker';
import { ErrorNote } from '@/components/vault/shared';

/** Collects the workflow's inputs, a project and files, then starts a run and opens it. */
export function RunWorkflowDialog({ workflow, open, onOpenChange, defaultProjectId }: {
  workflow: WorkflowDTO; open: boolean; onOpenChange: (o: boolean) => void; defaultProjectId?: string;
}) {
  const t = useTranslations('workflowsL.run');
  const router = useRouter();
  const qc = useQueryClient();
  const def = workflow.definition;
  const inputSteps = useMemo(() => def.steps.filter((s) => s.type === 'input'), [def.steps]);
  const textInputs = useMemo(() => inputSteps.filter((s) => s.accept !== 'files'), [inputSteps]);
  const fileInputs = inputSteps.filter((s) => s.accept === 'files');
  const wantsFiles = fileInputs.length > 0 || def.steps.some((s) => s.type === 'grid') || (def.acceptedFileTypes?.length ?? 0) > 0;

  // One required text field per text input step, plus the documents (required when the workflow reads files).
  const schema = useMemo(() => z.object({
    inputs: z.object(Object.fromEntries(textInputs.map((st) => [st.id, z.string().trim().min(1).max(20_000)]))),
    projectId: z.string(),
    fileIds: z.array(z.string()).min(wantsFiles ? 1 : 0).max(def.maxFiles ?? 10_000),
  }), [textInputs, wantsFiles, def.maxFiles]);
  const blank = () => ({ inputs: Object.fromEntries(textInputs.map((st) => [st.id, ''])), projectId: defaultProjectId ?? '', fileIds: [] as string[] });
  const form = useZodForm(schema, { defaultValues: blank() });
  const [projectId, fileIds] = form.watch(['projectId', 'fileIds']);
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });

  const run = useMutation({
    mutationFn: (v: z.output<typeof schema>) =>
      api.post<{ runId: string }>(`/workflows/${workflow.id}/run`, {
        inputs: Object.fromEntries(Object.entries(v.inputs as Record<string, string>).filter(([, x]) => x)),
        fileIds: v.fileIds,
        ...(v.projectId ? { projectId: v.projectId } : {}),
      }),
    onSuccess: ({ runId }) => {
      qc.invalidateQueries({ queryKey: ['agent-runs'] });
      onOpenChange(false);
      router.push('/agents/' + runId);
    },
  });

  useEffect(() => {
    if (!open) return;
    form.reset(blank());
    run.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workflow.id, defaultProjectId]);

  const overLimit = def.maxFiles != null && fileIds.length > def.maxFiles;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title', { name: workflow.name })} description={workflow.description || undefined} className="w-[min(640px,calc(100vw-32px))]">
        <Form form={form} onSubmit={(v) => run.mutate(v)} className="space-y-5">
          {textInputs.map((st, i) => (
            <FormField key={st.id} form={form} name={`inputs.${st.id}` as `inputs.${string}`} label={st.title} hint={st.prompt || undefined} required>
              {(f) => <Textarea {...f} autoFocus={i === 0} maxLength={20_000} className="min-h-16" />}
            </FormField>
          ))}

          <div className="space-y-2">
            <FormField
              form={form} name="projectId" required={wantsFiles}
              label={wantsFiles ? t('documents') : t('documentsOptional')}
              hint={fileInputs.map((st) => st.prompt || st.title).filter(Boolean).join(' · ') || t('chooseProjectHint')}
            >
              {(f) => (
                <Select className="w-full" {...f} onChange={(e) => { void f.onChange(e); form.setValue('fileIds', []); }} disabled={projects.isLoading}>
                  <option value="">{projects.isLoading ? t('loadingProjects') : t('noProject')}</option>
                  {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{t('projectReady', { name: p.name, count: p.readyCount })}</option>)}
                </Select>
              )}
            </FormField>
            {projectId && (
              <FilePicker projectId={projectId} selected={fileIds} accept={def.acceptedFileTypes} maxHeight={200}
                onChange={(ids) => form.setValue('fileIds', ids, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })} />
            )}
            {form.formState.errors.fileIds?.message && <p role="alert" className="text-xs text-negative">{wantsFiles && fileIds.length === 0 ? t('selectOne') : form.formState.errors.fileIds.message}</p>}
            <div className="flex flex-wrap gap-x-3 text-xs text-fg-subtle">
              {(def.acceptedFileTypes?.length ?? 0) > 0 && !SUPPORTED_EXTENSIONS.every((e) => def.acceptedFileTypes.includes(e)) && <span>{t('accepts', { types: def.acceptedFileTypes.map((ft) => '.' + ft).join(', ') })}</span>}
              {def.maxFiles != null && <span className={overLimit ? 'text-negative' : undefined}>{t('upToFiles', { count: def.maxFiles })}</span>}
              {!projects.isLoading && !projects.data?.length && <span>{t('noProjects')}</span>}
            </div>
          </div>

          {run.isError && <ErrorNote error={run.error} />}
          <FormRootError form={form} />

          <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
            <span className="text-xs text-fg-subtle">
              {overLimit ? t('tooMany') : t('reviewPlan')}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
              <SubmitButton form={form} loading={run.isPending}>{!run.isPending && <Play className="h-3.5 w-3.5" />}{t('runWorkflow')}</SubmitButton>
            </div>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

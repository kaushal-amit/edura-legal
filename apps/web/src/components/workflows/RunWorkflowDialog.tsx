'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import type { ProjectDTO, WorkflowDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { FilePicker } from '@/components/vault/FilePicker';
import { ErrorNote, Field } from '@/components/vault/shared';

/** Collects the workflow's inputs, a project and files, then starts a run and opens it. */
export function RunWorkflowDialog({ workflow, open, onOpenChange, defaultProjectId }: {
  workflow: WorkflowDTO; open: boolean; onOpenChange: (o: boolean) => void; defaultProjectId?: string;
}) {
  const t = useTranslations('workflowsL.run');
  const router = useRouter();
  const qc = useQueryClient();
  const def = workflow.definition;
  const inputSteps = useMemo(() => def.steps.filter((s) => s.type === 'input'), [def.steps]);
  const textInputs = inputSteps.filter((s) => s.accept !== 'files');
  const fileInputs = inputSteps.filter((s) => s.accept === 'files');
  const wantsFiles = fileInputs.length > 0 || def.steps.some((s) => s.type === 'grid') || (def.acceptedFileTypes?.length ?? 0) > 0;

  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [projectId, setProjectId] = useState('');
  const [fileIds, setFileIds] = useState<string[]>([]);
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });

  const run = useMutation({
    mutationFn: () =>
      api.post<{ runId: string }>(`/workflows/${workflow.id}/run`, {
        inputs: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)),
        fileIds,
        ...(projectId ? { projectId } : {}),
      }),
    onSuccess: ({ runId }) => {
      qc.invalidateQueries({ queryKey: ['agent-runs'] });
      onOpenChange(false);
      router.push('/agents/' + runId);
    },
  });

  useEffect(() => {
    if (!open) return;
    setInputs({});
    setFileIds([]);
    setProjectId(defaultProjectId ?? '');
    run.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, workflow.id, defaultProjectId]);

  const missingText = textInputs.some((s) => !inputs[s.id]?.trim());
  const overLimit = def.maxFiles != null && fileIds.length > def.maxFiles;
  const missingFiles = wantsFiles && fileIds.length === 0;
  const blocked = missingText || overLimit || missingFiles;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title', { name: workflow.name })} description={workflow.description || undefined} className="w-[min(640px,calc(100vw-32px))]">
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (!blocked) run.mutate(); }}>
          {textInputs.map((s, i) => (
            <Field key={s.id} label={s.title} hint={s.prompt || undefined}>
              <Textarea
                autoFocus={i === 0}
                value={inputs[s.id] ?? ''}
                maxLength={20_000}
                onChange={(e) => setInputs((m) => ({ ...m, [s.id]: e.target.value }))}
                className="min-h-16"
              />
            </Field>
          ))}

          <div className="space-y-2">
            <Field
              label={wantsFiles ? t('documents') : t('documentsOptional')}
              hint={fileInputs.map((s) => s.prompt || s.title).filter(Boolean).join(' · ') || t('chooseProjectHint')}
            >
              <Select className="w-full" value={projectId} onChange={(e) => { setProjectId(e.target.value); setFileIds([]); }} disabled={projects.isLoading}>
                <option value="">{projects.isLoading ? t('loadingProjects') : t('noProject')}</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{t('projectReady', { name: p.name, count: p.readyCount })}</option>)}
              </Select>
            </Field>
            {projectId && <FilePicker projectId={projectId} selected={fileIds} onChange={setFileIds} accept={def.acceptedFileTypes} maxHeight={200} />}
            <div className="flex flex-wrap gap-x-3 text-xs text-fg-subtle">
              {(def.acceptedFileTypes?.length ?? 0) > 0 && <span>{t('accepts', { types: def.acceptedFileTypes.map((ft) => '.' + ft).join(', ') })}</span>}
              {def.maxFiles != null && <span className={overLimit ? 'text-negative' : undefined}>{t('upToFiles', { count: def.maxFiles })}</span>}
              {!projects.isLoading && !projects.data?.length && <span>{t('noProjects')}</span>}
            </div>
          </div>

          {run.isError && <ErrorNote error={run.error} />}

          <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
            <span className="text-xs text-fg-subtle">
              {missingText ? t('answerEach') : missingFiles ? t('selectOne') : overLimit ? t('tooMany') : t('reviewPlan')}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
              <Button type="submit" loading={run.isPending} disabled={blocked}>{!run.isPending && <Play className="h-3.5 w-3.5" />}{t('runWorkflow')}</Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

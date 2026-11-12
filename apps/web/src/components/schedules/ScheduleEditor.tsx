'use client';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  MAX_KNOWLEDGE_SOURCES_PER_QUERY, MAX_PROJECTS_PER_QUERY,
  type AgentScheduleDTO, type KnowledgeSourceId, type WorkflowDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects, useSources } from '@/lib/hooks';
import { Button, Checkbox, Dialog, DialogContent, DialogFooter, Input, Select, Switch, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { CronField, browserTimeZone } from './CronField';

// Mirrors CreateAgentScheduleSchema.
const scheduleSchema = z.object({
  name: z.string().trim().min(1).max(200),
  task: z.string().trim().min(1).max(20_000),
  workflowId: z.string(),
  projectIds: z.array(z.string()).max(MAX_PROJECTS_PER_QUERY),
  sources: z.array(z.string()).max(MAX_KNOWLEDGE_SOURCES_PER_QUERY),
  cron: z.string().trim().min(1).max(120).refine((v) => v.split(/\s+/).length === 5, { message: 'validation.invalid' }),
  timezone: z.string().trim().min(1).max(64),
  autoApprove: z.boolean(),
  enabled: z.boolean(),
});

export function ScheduleEditor({ open, onOpenChange, schedule }: { open: boolean; onOpenChange: (o: boolean) => void; schedule: AgentScheduleDTO | null }) {
  const t = useTranslations('schedules.editor');
  const qc = useQueryClient();
  const projects = useProjects(open);
  const sources = useSources(open);
  const workflows = useQuery({ queryKey: ['workflows'], queryFn: () => api.get<WorkflowDTO[]>('/workflows'), enabled: open });

  const defaults = (): z.input<typeof scheduleSchema> => ({
    name: schedule?.name ?? '',
    task: schedule?.task ?? '',
    workflowId: schedule?.workflowId ?? '',
    projectIds: schedule?.context.projectIds ?? [],
    sources: schedule?.context.sources ?? [],
    cron: schedule?.cron ?? '0 8 * * *',
    timezone: schedule?.timezone ?? browserTimeZone(),
    autoApprove: schedule?.autoApprove ?? true,
    enabled: schedule?.enabled ?? true,
  });
  const form = useZodForm(scheduleSchema, { defaultValues: defaults() });
  useEffect(() => { if (open) form.reset(defaults()); }, [open, schedule]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: (v: z.output<typeof scheduleSchema>) => {
      const body = {
        name: v.name, task: v.task, workflowId: v.workflowId || null, cron: v.cron, timezone: v.timezone, autoApprove: v.autoApprove, enabled: v.enabled,
        context: { sources: v.sources as KnowledgeSourceId[], projectIds: v.projectIds, fileIds: schedule?.context.fileIds ?? [] },
      };
      return schedule ? api.patch<AgentScheduleDTO>(`/agent-schedules/${schedule.id}`, body) : api.post<AgentScheduleDTO>('/agent-schedules', body);
    },
    onSuccess: () => {
      toast.success(schedule ? t('updated') : t('created'));
      qc.invalidateQueries({ queryKey: ['agent-schedules'] });
      onOpenChange(false);
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  const usableSources = (sources.data ?? []).filter((s) => s.enabled && s.configured);
  const toggleIn = <T,>(list: T[], v: T, on: boolean, max: number): T[] => (on ? (list.length >= max ? list : [...list, v]) : list.filter((x) => x !== v));
  const timezone = form.watch('timezone');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={schedule ? t('editTitle') : t('newTitle')}
        description={t('description')}
        className="w-[min(680px,calc(100vw-32px))]"
      >
        <Form form={form} onSubmit={(v) => save.mutate(v)} className="flex flex-col gap-4">
          <FormField form={form} name="name" label={t('name')} required>
            {(f) => <Input {...f} placeholder={t('namePlaceholder')} maxLength={200} autoFocus />}
          </FormField>
          <FormField form={form} name="task" label={t('task')} hint={t('taskHint')} required>
            {(f) => <Textarea {...f} rows={4} placeholder={t('taskPlaceholder')} />}
          </FormField>
          <FormField form={form} name="workflowId" label={t('workflow')} hint={t('workflowHint')}>
            {(f) => (
              <Select className="w-full" {...f}>
                <option value="">{t('noWorkflow')}</option>
                {(workflows.data ?? []).filter((w) => w.published || w.system).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            )}
          </FormField>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField form={form} name="projectIds" label={t('vaultProjects', { max: MAX_PROJECTS_PER_QUERY })} render={({ value, setValue }) => (
              <div className="max-h-40 overflow-auto rounded-md border border-border p-2" role="group" aria-label={t('vaultProjects', { max: MAX_PROJECTS_PER_QUERY })}>
                {projects.isLoading && <p className="px-1 text-xs text-fg-subtle">{t('loading')}</p>}
                {projects.data?.length === 0 && <p className="px-1 text-xs text-fg-subtle">{t('noProjects')}</p>}
                {projects.data?.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 rounded px-1 py-1 text-ui hover:bg-surface-2">
                    <Checkbox checked={value.includes(p.id)} onCheckedChange={(v) => setValue(toggleIn(value, p.id, v === true, MAX_PROJECTS_PER_QUERY))} />
                    <span className="truncate">{p.name}</span>
                  </label>
                ))}
              </div>
            )} />
            <FormField form={form} name="sources" label={t('knowledgeSources', { max: MAX_KNOWLEDGE_SOURCES_PER_QUERY })} render={({ value, setValue }) => (
              <div className="max-h-40 overflow-auto rounded-md border border-border p-2" role="group" aria-label={t('knowledgeSources', { max: MAX_KNOWLEDGE_SOURCES_PER_QUERY })}>
                {sources.isLoading && <p className="px-1 text-xs text-fg-subtle">{t('loading')}</p>}
                {sources.data && usableSources.length === 0 && <p className="px-1 text-xs text-fg-subtle">{t('noSources')}</p>}
                {usableSources.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 rounded px-1 py-1 text-ui hover:bg-surface-2">
                    <Checkbox checked={value.includes(s.id)} onCheckedChange={(v) => setValue(toggleIn(value, String(s.id), v === true, MAX_KNOWLEDGE_SOURCES_PER_QUERY))} />
                    <span className="truncate">{s.name}</span>
                  </label>
                ))}
              </div>
            )} />
          </div>

          <FormField form={form} name="cron" label={t('when')} render={({ value, setValue }) => (
            <CronField cron={value} timezone={timezone} onChange={(v) => { setValue(v.cron); if (v.timezone !== timezone) form.setValue('timezone', v.timezone, { shouldDirty: true }); }} />
          )} />

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
              <span>
                <span className="block text-ui font-medium">{t('autoApprove')}</span>
                <span className="block text-xs text-fg-subtle">{t('autoApproveHint')}</span>
              </span>
              <Switch checked={form.watch('autoApprove')} onCheckedChange={(v) => form.setValue('autoApprove', v, { shouldDirty: true })} aria-label={t('autoApprove')} />
            </label>
            <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
              <span>
                <span className="block text-ui font-medium">{t('enabled')}</span>
                <span className="block text-xs text-fg-subtle">{t('enabledHint')}</span>
              </span>
              <Switch checked={form.watch('enabled')} onCheckedChange={(v) => form.setValue('enabled', v, { shouldDirty: true })} aria-label={t('enabled')} />
            </label>
          </div>

          <FormRootError form={form} />
          <DialogFooter className="pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{schedule ? t('save') : t('createSchedule')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

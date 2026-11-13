'use client';
import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Bot, FileStack, LayoutTemplate, Sparkles, Square } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type {
  MatterDetailDTO, MatterPlanDraftDTO, MatterTemplateDTO, MatterTemplateDefinitionDTO, ProjectDTO,
} from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { RoleSelect } from '@/components/party/Party'; // Phase 14 — P1

type Source = 'template' | 'ai' | 'blank';
type ProjectMode = 'none' | 'existing' | 'new';

export function PlanPreview({ definition, className }: { definition: MatterTemplateDefinitionDTO; className?: string }) {
  const tn = useTranslations('matters.newMatterDialog');
  return (
    <ol className={cn('space-y-3', className)}>
      {definition.phases.map((p, i) => (
        <li key={p.id ?? i}>
          <div className="eyebrow ">{i + 1}. {p.title}</div>
          <ul className="mt-1 space-y-1">
            {p.tasks.map((t, j) => (
              <li key={t.id ?? j} className="flex items-start gap-2 text-ui">
                {t.assigneeType === 'agent' ? <Bot className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" /> : <Square className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle" />}
                <span className="min-w-0 flex-1">
                  {t.title}
                  {t.workflowName && <span className="ml-1.5 text-2xs text-accent">· {t.workflowName}</span>}
                  {t.assigneeType === 'client' && <span className="ml-1.5 text-2xs text-caution">· {tn('clientTag')}</span>}
                  {t.reviewGate && <span className="ml-1.5 text-2xs text-fg-subtle">· {tn('reviewTag')}</span>}
                </span>
                {t.dueOffsetDays !== undefined && <span className="shrink-0 text-2xs text-fg-subtle">{tn('dayN', { day: t.dueOffsetDays })}</span>}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

// Messages are passed in translated: a zod custom message would bypass the error map.
const makeMatterSchema = (required: string) => z.object({
  name: z.string().trim().min(1).max(200),
  clientName: z.string().trim().max(200),
  matterNumber: z.string().trim().max(80),
  description: z.string().trim().max(6000),
  practiceArea: z.string().trim().max(120),
  source: z.enum(['template', 'ai', 'blank']),
  templateId: z.string(),
  plan: z.custom<MatterPlanDraftDTO | null>().nullable(),
  projectMode: z.enum(['none', 'existing', 'new']),
  projectId: z.string(),
  clientParty: z.string().trim().max(200), // Phase 14 — P1
  ourRole: z.string(),
}).superRefine((v, ctx) => {
  if (v.source === 'template' && !v.templateId) ctx.addIssue({ code: 'custom', path: ['templateId'], message: required });
  if (v.source === 'ai' && !v.plan) ctx.addIssue({ code: 'custom', path: ['plan'], message: required });
  if (v.projectMode === 'existing' && !v.projectId) ctx.addIssue({ code: 'custom', path: ['projectId'], message: required });
});
type MatterSchema = ReturnType<typeof makeMatterSchema>;
const matterDefaults = { name: '', clientName: '', matterNumber: '', description: '', practiceArea: '', source: 'template' as Source, templateId: '', plan: null, projectMode: 'new' as ProjectMode, projectId: '', clientParty: '', ourRole: '' };

export function NewMatterDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated: (m: MatterDetailDTO) => void;
}) {
  const tn = useTranslations('matters.newMatterDialog');
  const tc = useTranslations('common');
  const tv = useTranslations('validation');
  const schema = React.useMemo(() => makeMatterSchema(tv('required')), [tv]);
  const tp = useTranslations('partyP14');
  const form = useZodForm(schema, { defaultValues: matterDefaults });
  const [source, templateId, plan, projectMode, description, practiceArea, name] = form.watch(['source', 'templateId', 'plan', 'projectMode', 'description', 'practiceArea', 'name']);

  const templates = useQuery({ queryKey: ['matter-templates'], queryFn: () => api.get<MatterTemplateDTO[]>('/matter-templates'), enabled: open });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open && projectMode === 'existing' });
  const selected = templates.data?.find((t) => t.id === templateId) ?? null;

  React.useEffect(() => {
    if (open) form.reset(matterDefaults);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const draft = useMutation({
    mutationFn: () => api.post<MatterPlanDraftDTO>('/matters/draft-plan', { description, practiceArea: practiceArea || undefined }),
    onSuccess: (p) => {
      form.setValue('plan', p, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
      if (!name.trim()) form.setValue('name', p.name, { shouldDirty: true });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : tn('draftError')),
  });

  const create = useMutation({
    mutationFn: (v: z.output<MatterSchema>) => api.post<MatterDetailDTO>('/matters', {
      name: v.name, clientName: v.clientName, matterNumber: v.matterNumber || undefined,
      description: v.description,
      ...(v.source === 'template' && v.templateId ? { templateId: v.templateId } : {}),
      ...(v.source === 'ai' && v.plan ? { plan: { phases: v.plan.phases } } : {}),
      ...(v.projectMode === 'existing' && v.projectId ? { projectId: v.projectId } : {}),
      ...(v.projectMode === 'new' ? { createProject: true } : {}),
    }),
    onSuccess: async (m, v) => {
      // Phase 14 — P1: "We act for" (blank party name = the client name).
      if (v.clientParty || v.ourRole) await api.put(`/party/matter/${m.id}`, { name: v.clientParty, role: v.ourRole || null, roleOther: '' }).catch(() => undefined);
      toast.success(tn('created'));
      onOpenChange(false);
      onCreated(m);
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  const errors = form.formState.errors;
  const sourceBtn = (id: Source, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      role="radio"
      aria-checked={source === id}
      onClick={() => form.setValue('source', id, { shouldDirty: true })}
      className={cn(
        'flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-ui font-medium transition-colors sm:px-3',
        source === id ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:bg-surface-2',
      )}
    >
      {icon}{label}
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('title')} description={tn('description')} className="w-[min(760px,calc(100vw-32px))]">
        <Form form={form} onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)} className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FormField form={form} name="name" label={tn('matterName')} required className="sm:col-span-3">
              {(f) => <Input placeholder={tn('matterNamePlaceholder')} maxLength={200} autoFocus {...f} />}
            </FormField>
            <FormField form={form} name="clientName" label={tn('client')} className="sm:col-span-2">
              {(f) => <Input placeholder={tn('clientName')} maxLength={200} {...f} />}
            </FormField>
            <FormField form={form} name="matterNumber" label={tn('matterNumber')}>
              {(f) => <Input placeholder={tn('optional')} maxLength={80} {...f} />}
            </FormField>
            <FormField form={form} name="clientParty" label={tp('matterClientParty')} hint={tp('matterClientPartyHint')} className="sm:col-span-2">
              {(f) => <Input placeholder={tn('optional')} maxLength={200} {...f} />}
            </FormField>
            <FormField form={form} name="ourRole" label={tp('ourRole')}>{(f) => <RoleSelect {...f} className="w-full" />}</FormField>
          </div>

          <div role="radiogroup" aria-label={tn('planSource')} className="flex gap-2">
            {sourceBtn('template', tn('sourceTemplate'), <LayoutTemplate className="h-4 w-4" />)}
            {sourceBtn('ai', tn('sourceAi'), <Sparkles className="h-4 w-4" />)}
            {sourceBtn('blank', tn('sourceBlank'), <FileStack className="h-4 w-4" />)}
          </div>

          {source === 'template' && (
            <div>
              <div className="grid max-h-[300px] grid-cols-1 gap-2 overflow-auto pr-1 sm:grid-cols-2" role="radiogroup" aria-label={tn('template')}>
                {templates.isLoading ? Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24" />)
                  : (templates.data ?? []).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="radio"
                      aria-checked={templateId === t.id}
                      onClick={() => form.setValue('templateId', t.id, { shouldDirty: true, shouldValidate: form.formState.isSubmitted })}
                      className={cn(
                        'rounded-lg border p-3 text-left transition-colors ',
                        templateId === t.id ? 'border-accent bg-accent-soft/50' : errors.templateId ? 'border-negative/50' : 'border-border hover:border-border-strong',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-ui">{t.name}</span>
                        <Badge tone={t.system ? 'neutral' : 'accent'}>{t.system ? t.practiceArea : tn('workspace')}</Badge>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-fg-muted">{t.description}</p>
                      <p className="mt-1.5 text-2xs text-fg-subtle">{tn('templateCounts', { phases: t.phaseCount, tasks: t.taskCount, agents: t.agentTaskCount })}</p>
                    </button>
                  ))}
              </div>
              {errors.templateId && <p role="alert" className="mt-1.5 text-xs text-negative">{errors.templateId.message}</p>}
            </div>
          )}
          {source === 'template' && selected && (
            <details className="rounded-lg border border-border bg-surface-2/50 px-3 py-2">
              <summary className="cursor-pointer text-xs font-medium text-fg-muted">{tn('preview', { name: selected.name })}</summary>
              <PlanPreview definition={selected.definition} className="mt-2" />
            </details>
          )}

          {source !== 'template' && (
            <FormField form={form} name="description" label={source === 'ai' ? tn('describeMatter') : tn('descriptionLabel')} hint={source === 'ai' ? tn('describeHint') : undefined}>
              {(f) => <Textarea rows={4} maxLength={6000} placeholder={source === 'ai' ? tn('describePlaceholder') : tn('optional')} {...f} />}
            </FormField>
          )}
          {source === 'ai' && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <FormField form={form} name="practiceArea" label={tn('practiceArea')} className="flex-1">
                  {(f) => <Input placeholder={tn('practiceAreaPlaceholder')} maxLength={120} {...f} />}
                </FormField>
                <Button type="button" variant="secondary" onClick={() => draft.mutate()} loading={draft.isPending} disabled={description.trim().length < 10}>
                  <Sparkles className="h-4 w-4" />{plan ? tn('redraft') : tn('draftPlan')}
                </Button>
              </div>
              {errors.plan && <p role="alert" className="text-xs text-negative">{errors.plan.message}</p>}
              {plan && (
                <div className="max-h-[260px] overflow-auto rounded-lg border border-border bg-surface-2/50 p-3">
                  <div className="mb-2 flex items-center gap-2"><Badge tone="accent">{plan.practiceArea}</Badge></div>
                  {plan.summary && <p className="mb-3 text-xs text-fg-muted">{plan.summary}</p>}
                  <PlanPreview definition={plan} />
                </div>
              )}
            </div>
          )}

          <FormField form={form} name="projectMode" label={tn('vaultProject')} hint={tn('vaultProjectHint')}>
            {(f) => (
              <div className="flex flex-col gap-2 sm:flex-row">
                <Select {...f} className="sm:w-56">
                  <option value="new">{tn('projectNew')}</option>
                  <option value="existing">{tn('projectExisting')}</option>
                  <option value="none">{tn('projectNone')}</option>
                </Select>
                {projectMode === 'existing' && (
                  <Select {...form.register('projectId')} aria-label={tn('project')} aria-invalid={errors.projectId ? true : undefined} className="flex-1">
                    <option value="">{projects.isLoading ? tn('loading') : tn('chooseProject')}</option>
                    {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                )}
              </div>
            )}
          </FormField>
          {errors.projectId && <p role="alert" className="-mt-3 text-xs text-negative">{errors.projectId.message}</p>}

          <FormRootError form={form} />
          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={create.isPending}>{tn('createMatter')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

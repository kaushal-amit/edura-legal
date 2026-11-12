'use client';
import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Bot, FileStack, LayoutTemplate, Sparkles, Square } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type {
  MatterDetailDTO, MatterPlanDraftDTO, MatterTemplateDTO, MatterTemplateDefinitionDTO, ProjectDTO,
} from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Field, Input, Select, Skeleton, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

type Source = 'template' | 'ai' | 'blank';
type ProjectMode = 'none' | 'existing' | 'new';

export function PlanPreview({ definition, className }: { definition: MatterTemplateDefinitionDTO; className?: string }) {
  const tn = useTranslations('matters.newMatterDialog');
  return (
    <ol className={cn('space-y-3', className)}>
      {definition.phases.map((p, i) => (
        <li key={p.id ?? i}>
          <div className="text-[12px] font-medium uppercase tracking-wide text-fg-subtle">{i + 1}. {p.title}</div>
          <ul className="mt-1 space-y-1">
            {p.tasks.map((t, j) => (
              <li key={t.id ?? j} className="flex items-start gap-2 text-[13px]">
                {t.assigneeType === 'agent' ? <Bot className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" /> : <Square className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle" />}
                <span className="min-w-0 flex-1">
                  {t.title}
                  {t.workflowName && <span className="ml-1.5 text-[11px] text-accent">· {t.workflowName}</span>}
                  {t.assigneeType === 'client' && <span className="ml-1.5 text-[11px] text-caution">· {tn('clientTag')}</span>}
                  {t.reviewGate && <span className="ml-1.5 text-[11px] text-fg-subtle">· {tn('reviewTag')}</span>}
                </span>
                {t.dueOffsetDays !== undefined && <span className="shrink-0 text-[11px] text-fg-subtle">{tn('dayN', { day: t.dueOffsetDays })}</span>}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

export function NewMatterDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated: (m: MatterDetailDTO) => void;
}) {
  const tn = useTranslations('matters.newMatterDialog');
  const tc = useTranslations('common');
  const [source, setSource] = React.useState<Source>('template');
  const [templateId, setTemplateId] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [clientName, setClientName] = React.useState('');
  const [matterNumber, setMatterNumber] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [practiceArea, setPracticeArea] = React.useState('');
  const [plan, setPlan] = React.useState<MatterPlanDraftDTO | null>(null);
  const [projectMode, setProjectMode] = React.useState<ProjectMode>('new');
  const [projectId, setProjectId] = React.useState('');

  const templates = useQuery({ queryKey: ['matter-templates'], queryFn: () => api.get<MatterTemplateDTO[]>('/matter-templates'), enabled: open });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open && projectMode === 'existing' });
  const selected = templates.data?.find((t) => t.id === templateId) ?? null;

  React.useEffect(() => {
    if (!open) return;
    setSource('template'); setTemplateId(null); setName(''); setClientName(''); setMatterNumber('');
    setDescription(''); setPracticeArea(''); setPlan(null); setProjectMode('new'); setProjectId('');
  }, [open]);

  const draft = useMutation({
    mutationFn: () => api.post<MatterPlanDraftDTO>('/matters/draft-plan', { description, practiceArea: practiceArea || undefined }),
    onSuccess: (p) => {
      setPlan(p);
      if (!name.trim()) setName(p.name);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : tn('draftError')),
  });

  const create = useMutation({
    mutationFn: () => api.post<MatterDetailDTO>('/matters', {
      name: name.trim(), clientName: clientName.trim(), matterNumber: matterNumber.trim() || undefined,
      description: description.trim(),
      ...(source === 'template' && templateId ? { templateId } : {}),
      ...(source === 'ai' && plan ? { plan: { phases: plan.phases } } : {}),
      ...(projectMode === 'existing' && projectId ? { projectId } : {}),
      ...(projectMode === 'new' ? { createProject: true } : {}),
    }),
    onSuccess: (m) => {
      toast.success(tn('created'));
      onOpenChange(false);
      onCreated(m);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : tn('createError')),
  });

  const canCreate = name.trim().length > 0
    && (source !== 'template' || !!templateId)
    && (source !== 'ai' || !!plan)
    && (projectMode !== 'existing' || !!projectId);

  const sourceBtn = (id: Source, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      role="radio"
      aria-checked={source === id}
      onClick={() => setSource(id)}
      className={cn(
        'flex flex-1 items-center justify-center gap-1.5 rounded-[var(--radius)] border px-3 py-2 text-[13px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ring)]',
        source === id ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:bg-surface-2',
      )}
    >
      {icon}{label}
    </button>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={tn('title')} description={tn('description')} className="w-[min(760px,calc(100vw-32px))]">
        <form
          onSubmit={(e) => { e.preventDefault(); if (canCreate) create.mutate(); }}
          className="flex flex-col gap-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label={tn('matterName')} htmlFor="m-name" className="sm:col-span-3">
              <Input id="m-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={tn('matterNamePlaceholder')} required maxLength={200} autoFocus />
            </Field>
            <Field label={tn('client')} htmlFor="m-client" className="sm:col-span-2">
              <Input id="m-client" value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder={tn('clientName')} maxLength={200} />
            </Field>
            <Field label={tn('matterNumber')} htmlFor="m-number">
              <Input id="m-number" value={matterNumber} onChange={(e) => setMatterNumber(e.target.value)} placeholder={tn('optional')} maxLength={80} />
            </Field>
          </div>

          <div role="radiogroup" aria-label={tn('planSource')} className="flex gap-2">
            {sourceBtn('template', tn('sourceTemplate'), <LayoutTemplate className="h-4 w-4" />)}
            {sourceBtn('ai', tn('sourceAi'), <Sparkles className="h-4 w-4" />)}
            {sourceBtn('blank', tn('sourceBlank'), <FileStack className="h-4 w-4" />)}
          </div>

          {source === 'template' && (
            <div className="grid max-h-[300px] grid-cols-1 gap-2 overflow-auto pr-1 sm:grid-cols-2" role="radiogroup" aria-label={tn('template')}>
              {templates.isLoading ? Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24" />)
                : (templates.data ?? []).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="radio"
                    aria-checked={templateId === t.id}
                    onClick={() => setTemplateId(t.id)}
                    className={cn(
                      'rounded-lg border p-3 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ring)]',
                      templateId === t.id ? 'border-accent bg-accent-soft/50' : 'border-border hover:border-border-strong',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[13px]">{t.name}</span>
                      <Badge tone={t.system ? 'neutral' : 'accent'}>{t.system ? t.practiceArea : tn('workspace')}</Badge>
                    </div>
                    <p className="mt-1 line-clamp-2 text-[12px] text-fg-muted">{t.description}</p>
                    <p className="mt-1.5 text-[11px] text-fg-subtle">{tn('templateCounts', { phases: t.phaseCount, tasks: t.taskCount, agents: t.agentTaskCount })}</p>
                  </button>
                ))}
            </div>
          )}
          {source === 'template' && selected && (
            <details className="rounded-lg border border-border bg-surface-2/50 px-3 py-2">
              <summary className="cursor-pointer text-[12px] font-medium text-fg-muted">{tn('preview', { name: selected.name })}</summary>
              <PlanPreview definition={selected.definition} className="mt-2" />
            </details>
          )}

          {source !== 'template' && (
            <Field label={source === 'ai' ? tn('describeMatter') : tn('descriptionLabel')} htmlFor="m-desc" hint={source === 'ai' ? tn('describeHint') : undefined}>
              <Textarea id="m-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={4} maxLength={6000}
                placeholder={source === 'ai' ? tn('describePlaceholder') : tn('optional')} />
            </Field>
          )}
          {source === 'ai' && (
            <div className="flex flex-col gap-3">
              <div className="flex items-end gap-2">
                <Field label={tn('practiceArea')} htmlFor="m-pa" className="flex-1">
                  <Input id="m-pa" value={practiceArea} onChange={(e) => setPracticeArea(e.target.value)} placeholder={tn('practiceAreaPlaceholder')} maxLength={120} />
                </Field>
                <Button type="button" variant="secondary" onClick={() => draft.mutate()} loading={draft.isPending} disabled={description.trim().length < 10}>
                  <Sparkles className="h-4 w-4" />{plan ? tn('redraft') : tn('draftPlan')}
                </Button>
              </div>
              {plan && (
                <div className="max-h-[260px] overflow-auto rounded-lg border border-border bg-surface-2/50 p-3">
                  <div className="mb-2 flex items-center gap-2"><Badge tone="accent">{plan.practiceArea}</Badge></div>
                  {plan.summary && <p className="mb-3 text-[12px] text-fg-muted">{plan.summary}</p>}
                  <PlanPreview definition={plan} />
                </div>
              )}
            </div>
          )}

          <Field label={tn('vaultProject')} htmlFor="m-project" hint={tn('vaultProjectHint')}>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Select id="m-project" value={projectMode} onChange={(e) => setProjectMode(e.target.value as ProjectMode)} className="sm:w-56">
                <option value="new">{tn('projectNew')}</option>
                <option value="existing">{tn('projectExisting')}</option>
                <option value="none">{tn('projectNone')}</option>
              </Select>
              {projectMode === 'existing' && (
                <Select value={projectId} onChange={(e) => setProjectId(e.target.value)} aria-label={tn('project')} className="flex-1">
                  <option value="">{projects.isLoading ? tn('loading') : tn('chooseProject')}</option>
                  {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              )}
            </div>
          </Field>

          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={create.isPending} disabled={!canCreate}>{tn('createMatter')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

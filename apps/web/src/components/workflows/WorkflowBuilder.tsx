'use client';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowDown, ArrowUp, ChevronDown, ChevronRight, GitBranch, Plus, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { MODEL_TIERS, SUPPORTED_EXTENSIONS, type ModelTier, type WorkflowDTO, type WorkflowDefinition, type WorkflowStep } from '@edura/shared';
import { Button, Card, Input, PageHeader, Select, Skeleton, StatusDot, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { IconBtn, cleanColumn } from '@/components/grid/ColumnEditor';
import { Field, Menu, MenuItem, errMsg, useModelTierLabels } from '@/components/vault/shared';
import { StepEditor } from './StepEditor';
import { RetryPolicyFields, WorkflowAssistant } from './WorkflowAssistant'; // Phase 8 — F
import { STEP_META, STEP_TYPES, newStep, normalizeDefinition, stepProblem, stepSummary, type StepType } from './meta';

const DEFAULT_CATEGORIES = ['General', 'Transactional', 'Litigation', 'Regulatory', 'Due diligence', 'Drafting'];

export interface BuilderSeed { name: string; description: string; category: string; definition: WorkflowDefinition }

function cleanDefinition(d: WorkflowDefinition): WorkflowDefinition {
  return {
    ...d,
    steps: d.steps.map((s) => (s.type === 'grid' ? { ...s, title: s.title.trim(), columns: s.columns.map(cleanColumn) } : { ...s, title: s.title.trim() })),
  };
}

/**
 * Workflow builder: describe → AI draft → edit typed steps → save / publish.
 * `workflow` = edit an existing one; `seed` = prefill a new one (e.g. duplicating a system workflow).
 */
export function WorkflowBuilder({ workflow, seed }: { workflow?: WorkflowDTO; seed?: BuilderSeed }) {
  const t = useTranslations('workflowsL.builder');
  const tw = useTranslations('workflowsL');
  const modelTierLabels = useModelTierLabels();
  const router = useRouter();
  const qc = useQueryClient();
  const init = workflow ?? seed;
  const [name, setName] = useState(init?.name ?? '');
  const [description, setDescription] = useState(init?.description ?? '');
  const [category, setCategory] = useState(init?.category ?? 'General');
  const [def, setDef] = useState<WorkflowDefinition>(() => normalizeDefinition(init?.definition));
  const [brief, setBrief] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [dirty, setDirty] = useState(false);

  const all = useQuery({ queryKey: ['workflows'], queryFn: () => api.get<WorkflowDTO[]>('/workflows') });
  const categories = useMemo(
    () => Array.from(new Set([...DEFAULT_CATEGORIES, ...(all.data ?? []).map((w) => w.category).filter(Boolean)])).sort(),
    [all.data],
  );

  const touch = () => setDirty(true);
  const setSteps = (steps: WorkflowStep[]) => { setDef((d) => ({ ...d, steps })); touch(); };
  const toggle = (id: string) => setExpanded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= def.steps.length) return;
    const next = [...def.steps];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setSteps(next);
  };
  const addStep = (type: StepType) => {
    const s = newStep(type);
    setSteps([...def.steps, s]);
    setExpanded((e) => new Set(e).add(s.id));
  };

  const draft = useMutation({
    mutationFn: () => api.post<WorkflowDefinition>('/workflows/draft', { description: brief.trim() }),
    onSuccess: (d) => {
      const next = normalizeDefinition(d);
      setDef(next);
      setExpanded(new Set());
      if (!description.trim()) setDescription(brief.trim().slice(0, 2000));
      touch();
      toast.success(t('drafted', { count: next.steps.length }));
    },
    onError: (e) => toast.error(errMsg(e, t('draftFailed'))),
  });

  const problems = def.steps.map((st) => stepProblem(st, tw));
  const firstProblem = !name.trim() ? t('nameIt') : def.steps.length === 0 ? t('addOneStep') : problems.some(Boolean) ? t('someIncomplete') : null;

  const save = useMutation({
    mutationFn: async (publish: boolean) => {
      const body = { name: name.trim(), description: description.trim(), category: category.trim() || 'General', definition: cleanDefinition(def) };
      let w = workflow ? await api.patch<WorkflowDTO>('/workflows/' + workflow.id, body) : await api.post<WorkflowDTO>('/workflows', body);
      if (publish && !w.published) w = await api.post<WorkflowDTO>(`/workflows/${w.id}/publish`);
      return w;
    },
    onSuccess: (w, publish) => {
      qc.invalidateQueries({ queryKey: ['workflows'] });
      qc.setQueryData(['workflow', w.id], w);
      setDirty(false);
      toast.success(publish ? t('published') : t('saved'));
      router.push('/workflows/' + w.id);
    },
    onError: (e) => toast.error(errMsg(e, t('saveFailed'))),
  });

  const submit = (publish: boolean) => {
    if (firstProblem) {
      toast.error(firstProblem);
      const bad = def.steps.filter((_, i) => problems[i]).map((s) => s.id);
      if (bad.length) setExpanded((e) => new Set([...e, ...bad]));
      return;
    }
    save.mutate(publish);
  };

  const backHref = workflow ? '/workflows/' + workflow.id : '/workflows';

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div
        onClickCapture={(e) => {
          if (dirty && (e.target as HTMLElement).closest('nav a') && !window.confirm(t('discard'))) { e.preventDefault(); e.stopPropagation(); }
        }}
      >
        <PageHeader
          breadcrumb={[{ label: workflow ? workflow.name : t('workflows'), href: backHref }]}
          title={workflow ? t('editWorkflow') : t('newWorkflow')}
          meta={workflow && (workflow.published ? <StatusDot tone="positive" label={t('publishedVersion', { version: workflow.version })} /> : <StatusDot tone="caution" label={t('draft')} />)}
          actions={
            <>
              <Button variant="secondary" loading={save.isPending && save.variables === false} disabled={save.isPending} onClick={() => submit(false)}>
                {workflow?.published ? t('saveChanges') : t('saveDraft')}
              </Button>
              {!workflow?.published && (
                <Button loading={save.isPending && save.variables === true} disabled={save.isPending} onClick={() => submit(true)}>{t('saveAndPublish')}</Button>
              )}
            </>
          }
        />
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <div className="grid max-w-6xl gap-8 px-4 py-6 sm:px-8 lg:grid-cols-[minmax(0,1fr)_320px]">
          {/* Steps */}
          <div className="min-w-0 space-y-6">
            <Card className="p-4">
              <div className="mb-2 flex items-center gap-2 text-sm font-medium"><Sparkles className="h-4 w-4 text-accent" />{t('describe')}</div>
              <Textarea
                value={brief}
                maxLength={4000}
                onChange={(e) => setBrief(e.target.value)}
                placeholder={t('briefPlaceholder')}
                className="min-h-20"
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-xs text-fg-subtle">
                  {def.steps.length > 0 ? t('redraftNote') : t('draftNote')}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={draft.isPending}
                  disabled={brief.trim().length < 10}
                  onClick={() => { if (def.steps.length === 0 || window.confirm(t('replaceConfirm'))) draft.mutate(); }}
                >
                  {!draft.isPending && <Sparkles className="h-3.5 w-3.5" />}{def.steps.length ? t('redraftSteps') : t('draftSteps')}
                </Button>
              </div>
            </Card>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <h2 className="eyebrow">{t('steps')} <span className="ml-1 tabular-nums">{def.steps.length}</span></h2>
                {def.steps.length > 1 && (
                  <button type="button" className="rounded text-xs text-fg-muted hover:text-fg" onClick={() => setExpanded(expanded.size ? new Set() : new Set(def.steps.map((s) => s.id)))}>
                    {expanded.size ? t('collapseAll') : t('expandAll')}
                  </button>
                )}
              </div>

              {def.steps.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border-strong px-6 py-10 text-center text-ui text-fg-muted">
                  {t('noSteps')}
                </div>
              ) : (
                <ol className="relative space-y-3 before:absolute before:bottom-4 before:left-[19px] before:top-4 before:w-px before:bg-border">
                  {def.steps.map((s, i) => {
                    const meta = STEP_META[s.type];
                    const Icon = meta.icon;
                    const open = expanded.has(s.id);
                    const problem = problems[i];
                    return (
                      <li key={s.id} className="relative flex gap-3">
                        <span
                          className={cn(
                            'relative z-10 mt-2 flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-full border bg-surface text-fg-muted',
                            problem ? 'border-caution' : open ? 'border-fg-subtle text-fg' : 'border-border',
                          )}
                          title={tw('stepMeta.' + s.type + '.label')}
                        >
                          <Icon className="h-4 w-4" />
                        </span>
                        <Card className={cn('min-w-0 flex-1 overflow-hidden', open && 'border-border-strong shadow-raised')}>
                          <div className="flex items-center gap-2 px-3 py-2.5">
                            <button type="button" onClick={() => toggle(s.id)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 rounded text-left">
                              {open ? <ChevronDown className="h-4 w-4 shrink-0 text-fg-subtle" /> : <ChevronRight className="h-4 w-4 shrink-0 text-fg-subtle" />}
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-2">
                                  <span className="text-xs tabular-nums text-fg-subtle">{i + 1}</span>
                                  <span className="truncate text-sm font-medium">{s.title || t('untitledStep')}</span>
                                  <span className="hidden shrink-0 text-xs text-fg-subtle sm:inline">{tw('stepMeta.' + s.type + '.label')}</span>
                                  {s.type === 'branch' && <GitBranch className="h-3.5 w-3.5 shrink-0 text-fg-subtle" />}
                                  {s.optional && <span className="shrink-0 rounded-md bg-surface-2 px-1.5 text-2xs text-fg-muted">{t('optional')}</span>}
                                </span>
                                {!open && <span className="block truncate text-xs text-fg-muted">{stepSummary(s, tw)}</span>}
                              </span>
                            </button>
                            {problem && (
                              <span className="flex shrink-0 items-center gap-1 text-xs text-caution" title={problem}><AlertCircle className="h-3.5 w-3.5" />{t('incomplete')}</span>
                            )}
                            <div className="flex shrink-0 items-center gap-0.5">
                              <IconBtn label={t('moveUp')} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
                              <IconBtn label={t('moveDown')} disabled={i === def.steps.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
                              <IconBtn label={t('deleteStep')} onClick={() => setSteps(def.steps.filter((x) => x.id !== s.id))}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                            </div>
                          </div>
                          {open && (
                            <div className="border-t border-border bg-surface-raised px-4 py-4">
                              <StepEditor step={s} steps={def.steps} onChange={(next) => setSteps(def.steps.map((x) => (x.id === s.id ? next : x)))} />
                              {problem && <p className="mt-3 text-xs text-caution">{problem}.</p>}
                            </div>
                          )}
                        </Card>
                      </li>
                    );
                  })}
                </ol>
              )}

              <div className="mt-3 pl-[50px]">
                <Menu align="start" trigger={<Button variant="secondary" size="sm"><Plus className="h-3.5 w-3.5" />{t('addStep')}</Button>}>
                  {STEP_TYPES.map((st) => {
                    const Icon = STEP_META[st].icon;
                    return (
                      <MenuItem key={st} icon={<Icon />} onSelect={() => addStep(st)}>
                        <span>
                          <span className="block">{tw('stepMeta.' + st + '.label')}</span>
                          <span className="block max-w-64 text-xs text-fg-subtle">{tw('stepMeta.' + st + '.description')}</span>
                        </span>
                      </MenuItem>
                    );
                  })}
                </Menu>
              </div>
            </div>
          </div>

          {/* Details */}
          <aside className="space-y-4">
            {workflow && !workflow.system && (
              <WorkflowAssistant
                workflow={workflow}
                dirty={dirty}
                onAccepted={(w) => { qc.setQueryData(['workflow', w.id], w); qc.invalidateQueries({ queryKey: ['workflows'] }); setDef(normalizeDefinition(w.definition)); setDirty(false); }}
              />
            )}
            <Card className="space-y-4 p-4">
              <h2 className="eyebrow">{t('details')}</h2>
              <Field label={t('name')}><Input value={name} maxLength={200} onChange={(e) => { setName(e.target.value); touch(); }} placeholder={t('namePlaceholder')} /></Field>
              <Field label={t('description')}><Textarea value={description} maxLength={2000} onChange={(e) => { setDescription(e.target.value); touch(); }} placeholder={t('descriptionPlaceholder')} className="min-h-20" /></Field>
              <Field label={t('category')}>
                <Input list="workflow-categories" value={category} maxLength={80} onChange={(e) => { setCategory(e.target.value); touch(); }} />
                <datalist id="workflow-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
              </Field>
            </Card>

            <Card className="space-y-4 p-4">
              <h2 className="eyebrow">{t('runSettings')}</h2>
              <Field label={t('defaultModel')} hint={modelTierLabels[def.modelTier].hint}>
                <Select className="w-full" value={def.modelTier} onChange={(e) => { setDef((d) => ({ ...d, modelTier: e.target.value as ModelTier })); touch(); }}>
                  {MODEL_TIERS.map((t) => <option key={t} value={t}>{modelTierLabels[t].label}</option>)}
                </Select>
              </Field>
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-medium text-fg-muted">{t('acceptedTypes')}</span>
                  <span className="text-xs text-fg-subtle">{def.acceptedFileTypes.length ? t('nSelected', { count: def.acceptedFileTypes.length }) : t('any')}</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {SUPPORTED_EXTENSIONS.map((ext) => {
                    const on = def.acceptedFileTypes.includes(ext);
                    return (
                      <button
                        key={ext}
                        type="button"
                        aria-pressed={on}
                        onClick={() => { setDef((d) => ({ ...d, acceptedFileTypes: on ? d.acceptedFileTypes.filter((x) => x !== ext) : [...d.acceptedFileTypes, ext] })); touch(); }}
                        className={cn(
                          'rounded-md border px-1.5 py-0.5 text-2xs font-medium uppercase transition-colors',
                          on ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:border-border-strong hover:text-fg',
                        )}
                      >
                        {ext}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-xs text-fg-subtle">{t('leaveUnselected')}</p>
              </div>
              <RetryPolicyFields value={def.retry} onChange={(retry) => { setDef(({ retry: _r, ...d }) => (retry ? { ...d, retry } : d)); touch(); }} />
              <Field label={t('maxFiles')}>
                <Input
                  type="number"
                  min={1}
                  value={def.maxFiles ?? ''}
                  onChange={(e) => {
                    const n = parseInt(e.target.value, 10);
                    setDef(({ maxFiles: _drop, ...d }) => (Number.isFinite(n) && n > 0 ? { ...d, maxFiles: n } : d));
                    touch();
                  }}
                  placeholder={t('noLimit')}
                />
              </Field>
            </Card>
          </aside>
        </div>
      </div>
    </div>
  );
}

export function BuilderSkeleton() {
  return (
    <div className="space-y-4 px-4 py-8 sm:px-8" aria-busy="true">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-28 w-full max-w-3xl rounded-lg" />
      <Skeleton className="h-14 w-full max-w-3xl rounded-lg" />
      <Skeleton className="h-14 w-full max-w-3xl rounded-lg" />
    </div>
  );
}

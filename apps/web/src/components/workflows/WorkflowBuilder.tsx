'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowDown, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, Plus, Sparkles, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { MODEL_TIERS, SUPPORTED_EXTENSIONS, type ModelTier, type WorkflowDTO, type WorkflowDefinition, type WorkflowStep } from '@edura/shared';
import { Badge, Button, Card, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { IconBtn, cleanColumn } from '@/components/grid/ColumnEditor';
import { Field, MODEL_TIER_LABELS, Menu, MenuItem, Select, Skeleton, errMsg } from '@/components/vault/shared';
import { StepEditor } from './StepEditor';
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
      toast.success(`Drafted ${next.steps.length} step${next.steps.length === 1 ? '' : 's'}. Review and edit below.`);
    },
    onError: (e) => toast.error(errMsg(e, 'Could not draft the workflow')),
  });

  const problems = def.steps.map(stepProblem);
  const firstProblem = !name.trim() ? 'Name the workflow' : def.steps.length === 0 ? 'Add at least one step' : problems.some(Boolean) ? 'Some steps are incomplete' : null;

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
      toast.success(publish ? 'Workflow published to the workspace' : 'Workflow saved');
      router.push('/workflows/' + w.id);
    },
    onError: (e) => toast.error(errMsg(e, 'Could not save the workflow')),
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
      <header className="flex items-end justify-between gap-4 border-b border-border px-8 pb-4 pt-6">
        <div className="min-w-0">
          <Link
            href={backHref}
            onClick={(e) => { if (dirty && !window.confirm('Discard unsaved changes?')) e.preventDefault(); }}
            className="mb-1.5 inline-flex items-center gap-1 rounded text-xs text-fg-muted hover:text-fg"
          >
            <ChevronLeft className="h-3.5 w-3.5" />{workflow ? workflow.name : 'Workflows'}
          </Link>
          <h1 className="font-display text-[26px]">{workflow ? 'Edit workflow' : 'New workflow'}</h1>
        </div>
        <div className="flex items-center gap-2">
          {workflow && (workflow.published ? <Badge tone="positive">Published · v{workflow.version}</Badge> : <Badge>Draft</Badge>)}
          <Button variant="secondary" loading={save.isPending && save.variables === false} disabled={save.isPending} onClick={() => submit(false)}>
            {workflow?.published ? 'Save changes' : 'Save draft'}
          </Button>
          {!workflow?.published && (
            <Button loading={save.isPending && save.variables === true} disabled={save.isPending} onClick={() => submit(true)}>Save and publish</Button>
          )}
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)_320px] gap-6 px-8 py-6">
          {/* Steps */}
          <div className="min-w-0 space-y-5">
            <Card className="p-4">
              <div className="mb-2 flex items-center gap-2 text-sm font-medium"><Sparkles className="h-4 w-4 text-accent" />Describe the workflow</div>
              <Textarea
                value={brief}
                maxLength={4000}
                onChange={(e) => setBrief(e.target.value)}
                placeholder="e.g. Review a supplier MSA against our playbook: ask which side we act for, find liability, indemnity and termination clauses, flag departures, then draft an issues list for the client."
                className="min-h-20"
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-xs text-fg-subtle">
                  {def.steps.length > 0 ? 'Drafting again replaces the steps below.' : 'Steps are drafted for you to edit. Or build them by hand below.'}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  loading={draft.isPending}
                  disabled={brief.trim().length < 10}
                  onClick={() => { if (def.steps.length === 0 || window.confirm('Replace the current steps with a new draft?')) draft.mutate(); }}
                >
                  {!draft.isPending && <Sparkles className="h-3.5 w-3.5" />}{def.steps.length ? 'Redraft steps' : 'Draft steps'}
                </Button>
              </div>
            </Card>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-medium">Steps <span className="font-normal text-fg-subtle">({def.steps.length})</span></h2>
                {def.steps.length > 1 && (
                  <button type="button" className="rounded text-xs text-fg-muted hover:text-fg" onClick={() => setExpanded(expanded.size ? new Set() : new Set(def.steps.map((s) => s.id)))}>
                    {expanded.size ? 'Collapse all' : 'Expand all'}
                  </button>
                )}
              </div>

              {def.steps.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border-strong px-6 py-10 text-center text-sm text-fg-muted">
                  No steps yet. Describe the workflow above, or add the first step.
                </div>
              ) : (
                <ol className="space-y-2">
                  {def.steps.map((s, i) => {
                    const meta = STEP_META[s.type];
                    const Icon = meta.icon;
                    const open = expanded.has(s.id);
                    const problem = problems[i];
                    return (
                      <li key={s.id}>
                        <Card className={cn('overflow-hidden', open && 'border-border-strong')}>
                          <div className="flex items-center gap-2 px-3 py-2.5">
                            <button type="button" onClick={() => toggle(s.id)} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2.5 rounded text-left">
                              {open ? <ChevronDown className="h-4 w-4 shrink-0 text-fg-subtle" /> : <ChevronRight className="h-4 w-4 shrink-0 text-fg-subtle" />}
                              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[11px] font-semibold text-fg-muted">{i + 1}</span>
                              <Icon className="h-4 w-4 shrink-0 text-accent" />
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center gap-2">
                                  <span className="truncate text-sm font-medium">{s.title || 'Untitled step'}</span>
                                  <span className="shrink-0 rounded bg-surface-3 px-1 py-px text-[10px] text-fg-muted">{meta.label}</span>
                                </span>
                                {!open && <span className="block truncate text-xs text-fg-muted">{stepSummary(s)}</span>}
                              </span>
                            </button>
                            {problem && (
                              <span className="flex shrink-0 items-center gap-1 text-xs text-caution" title={problem}><AlertCircle className="h-3.5 w-3.5" />Incomplete</span>
                            )}
                            <div className="flex shrink-0 items-center gap-0.5">
                              <IconBtn label="Move step up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" /></IconBtn>
                              <IconBtn label="Move step down" disabled={i === def.steps.length - 1} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" /></IconBtn>
                              <IconBtn label="Delete step" onClick={() => setSteps(def.steps.filter((x) => x.id !== s.id))}><Trash2 className="h-3.5 w-3.5" /></IconBtn>
                            </div>
                          </div>
                          {open && (
                            <div className="border-t border-border bg-surface-2/50 px-4 py-4">
                              <StepEditor step={s} onChange={(next) => setSteps(def.steps.map((x) => (x.id === s.id ? next : x)))} />
                              {problem && <p className="mt-3 text-xs text-caution">{problem}.</p>}
                            </div>
                          )}
                        </Card>
                      </li>
                    );
                  })}
                </ol>
              )}

              <div className="mt-3">
                <Menu align="start" trigger={<Button variant="secondary" size="sm"><Plus className="h-3.5 w-3.5" />Add step</Button>}>
                  {STEP_TYPES.map((t) => {
                    const Icon = STEP_META[t].icon;
                    return (
                      <MenuItem key={t} icon={<Icon />} onSelect={() => addStep(t)}>
                        <span>
                          <span className="block">{STEP_META[t].label}</span>
                          <span className="block max-w-64 text-xs text-fg-subtle">{STEP_META[t].description}</span>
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
            <Card className="space-y-4 p-4">
              <h2 className="text-sm font-medium">Details</h2>
              <Field label="Name"><Input value={name} maxLength={200} onChange={(e) => { setName(e.target.value); touch(); }} placeholder="e.g. Supplier MSA issues list" /></Field>
              <Field label="Description"><Textarea value={description} maxLength={2000} onChange={(e) => { setDescription(e.target.value); touch(); }} placeholder="What does it produce, and when should it be used?" className="min-h-20" /></Field>
              <Field label="Category">
                <Input list="workflow-categories" value={category} maxLength={80} onChange={(e) => { setCategory(e.target.value); touch(); }} />
                <datalist id="workflow-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
              </Field>
            </Card>

            <Card className="space-y-4 p-4">
              <h2 className="text-sm font-medium">Run settings</h2>
              <Field label="Default model" hint={MODEL_TIER_LABELS[def.modelTier].hint}>
                <Select value={def.modelTier} onChange={(e) => { setDef((d) => ({ ...d, modelTier: e.target.value as ModelTier })); touch(); }}>
                  {MODEL_TIERS.map((t) => <option key={t} value={t}>{MODEL_TIER_LABELS[t].label}</option>)}
                </Select>
              </Field>
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-xs font-medium text-fg-muted">Accepted file types</span>
                  <span className="text-xs text-fg-subtle">{def.acceptedFileTypes.length ? `${def.acceptedFileTypes.length} selected` : 'Any'}</span>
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
                          'rounded border px-1.5 py-0.5 text-[11px] font-medium uppercase transition-colors',
                          on ? 'border-accent bg-accent-soft text-accent' : 'border-border text-fg-muted hover:border-border-strong hover:text-fg',
                        )}
                      >
                        {ext}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-xs text-fg-subtle">Leave all unselected to accept any supported file.</p>
              </div>
              <Field label="Maximum files per run (optional)">
                <Input
                  type="number"
                  min={1}
                  value={def.maxFiles ?? ''}
                  onChange={(e) => {
                    const n = parseInt(e.target.value, 10);
                    setDef(({ maxFiles: _drop, ...d }) => (Number.isFinite(n) && n > 0 ? { ...d, maxFiles: n } : d));
                    touch();
                  }}
                  placeholder="No limit"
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
    <div className="space-y-4 px-8 py-8" aria-busy="true">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-28 w-full max-w-3xl rounded-lg" />
      <Skeleton className="h-14 w-full max-w-3xl rounded-lg" />
      <Skeleton className="h-14 w-full max-w-3xl rounded-lg" />
    </div>
  );
}

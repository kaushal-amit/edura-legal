'use client';
/**
 * Phase 8 — F: editors for the new workflow step types (branch, file output, deep analysis, connector tool, office
 * edit) and the "optional step" switch every step has. They render inside StepEditor's form.
 */
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BRANCH_RULE_OPERATORS, FILE_OUTPUT_FORMATS, type BranchCondition, type KnowledgeSourceId, type WorkflowStep } from '@edura/shared';
import { Input, Select, Textarea } from '@/components/ui';
import { FormField } from '@/components/ui/form';
import { api } from '@/lib/api';
import { Check } from '@/components/vault/shared';
import { useSourceLabel } from '@/components/research/shared';
import { SourceChecks, type StepForm } from './StepEditor';

type ConnectorTool = { connectorId: string; connectorName: string; tool: string; description: string; requiresConfirmation: boolean };

const set = (form: StepForm, name: string, value: unknown) =>
  form.setValue(name as never, value as never, { shouldDirty: true, shouldTouch: true, shouldValidate: form.formState.submitCount > 0 || !!form.formState.errors[name as keyof typeof form.formState.errors] });

export function OptionalToggle({ form }: { form: StepForm }) {
  const t = useTranslations('workflowsP8.step');
  const optional = !!form.watch('optional');
  return (
    <label className="flex cursor-pointer items-start gap-2 border-t border-border pt-3 text-ui">
      <Check checked={optional} onChange={(e) => set(form, 'optional', e.target.checked || undefined)} className="mt-0.5" />
      <span><span className="font-medium">{t('optional')}</span><span className="block text-xs text-fg-subtle">{t('optionalHint')}</span></span>
    </label>
  );
}

function StepOptions({ steps, exclude }: { steps: WorkflowStep[]; exclude: string }) {
  const t = useTranslations('workflowsP8.step');
  const idx = steps.findIndex((s) => s.id === exclude);
  return (
    <>
      <option value="">{t('chooseStep')}</option>
      {steps.slice(0, idx < 0 ? steps.length : idx).map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.title || s.id}</option>)}
    </>
  );
}

function LaterSteps({ steps, current, selected, onChange }: { steps: WorkflowStep[]; current: string; selected: string[]; onChange: (ids: string[]) => void }) {
  const t = useTranslations('workflowsP8.step');
  const idx = steps.findIndex((s) => s.id === current);
  const later = steps.slice(idx + 1);
  if (later.length === 0) return <p className="text-xs text-fg-subtle">{t('noLaterSteps')}</p>;
  return (
    <div className="flex flex-col gap-1">
      {later.map((s) => {
        const on = selected.includes(s.id);
        return (
          <label key={s.id} className="flex cursor-pointer items-center gap-1.5 text-ui">
            <Check checked={on} onChange={() => onChange(on ? selected.filter((x) => x !== s.id) : [...selected, s.id])} />
            {steps.indexOf(s) + 1}. {s.title || s.id}
          </label>
        );
      })}
    </div>
  );
}

export function StepEditorP8({ form, step, steps }: { form: StepForm; step: WorkflowStep; steps: WorkflowStep[] }) {
  const t = useTranslations('workflowsP8.step');
  const sourceLabel = useSourceLabel();
  const tools = useQuery({
    queryKey: ['workflow-connector-tools'],
    queryFn: () => api.get<ConnectorTool[]>('/workflows-p8/connector-tools'),
    enabled: step.type === 'connector',
    staleTime: 60_000,
  });

  switch (step.type) {
    case 'branch': {
      const c = step.condition;
      return (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField form={form} name="condition.stepId" label={t('decideOn')} required>
              {(f) => <Select className="w-full" {...f}><StepOptions steps={steps} exclude={step.id} /></Select>}
            </FormField>
            <FormField
              form={form} name="condition.mode" label={t('decideBy')}
              render={({ value, id }) => (
                <Select
                  id={id} className="w-full" value={value as string}
                  onChange={(e) => set(form, 'condition', (e.target.value === 'model'
                    ? { mode: 'model', stepId: c.stepId, question: '' }
                    : { mode: 'rule', stepId: c.stepId, operator: 'contains', value: '', caseSensitive: false }) satisfies BranchCondition)}
                >
                  <option value="model">{t('byModel')}</option>
                  <option value="rule">{t('byRule')}</option>
                </Select>
              )}
            />
          </div>
          {c.mode === 'model' ? (
            <FormField form={form} name="condition.question" label={t('question')} hint={t('questionHint')} required>
              {(f) => <Input maxLength={2000} placeholder={t('questionPlaceholder')} {...f} />}
            </FormField>
          ) : (
            <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
              <FormField form={form} name="condition.operator" label={t('operator')}>
                {(f) => <Select className="w-full" {...f}>{BRANCH_RULE_OPERATORS.map((o) => <option key={o} value={o}>{t(`operators.${o}`)}</option>)}</Select>}
              </FormField>
              {!['is_empty', 'not_empty'].includes(c.operator) && (
                <FormField form={form} name="condition.value" label={t('value')}>
                  {(f) => <Input maxLength={2000} {...f} />}
                </FormField>
              )}
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField
              form={form} name="ifTrue" label={t('ifYes')}
              render={({ value, setValue }) => <LaterSteps steps={steps} current={step.id} selected={(value as string[]) ?? []} onChange={(ids) => { setValue(ids as never); void form.trigger('ifTrue'); }} />}
            />
            <FormField
              form={form} name="ifFalse" label={t('ifNo')}
              render={({ value, setValue }) => <LaterSteps steps={steps} current={step.id} selected={(value as string[]) ?? []} onChange={(ids) => { setValue(ids as never); void form.trigger('ifTrue'); }} />}
            />
          </div>
          <p className="text-xs text-fg-subtle">{t('branchHint')}</p>
        </div>
      );
    }
    case 'file_output':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField form={form} name="format" label={t('format')}>
            {(f) => <Select className="w-full" {...f}>{FILE_OUTPUT_FORMATS.map((x) => <option key={x} value={x}>{t(`formats.${x}`)}</option>)}</Select>}
          </FormField>
          <FormField form={form} name="fromStepId" label={t('fromStep')}>
            {(f) => <Select className="w-full" {...f}><StepOptions steps={steps} exclude={step.id} /></Select>}
          </FormField>
          <FormField form={form} name="fileName" label={t('fileName')}>
            {(f) => <Input maxLength={200} placeholder={t('fileNamePlaceholder')} {...f} />}
          </FormField>
          <FormField form={form} name="saveTo" label={t('saveTo')}>
            {(f) => (
              <Select className="w-full" {...f}>
                <option value="project">{t('saveToProject')}</option>
                <option value="none">{t('saveToMine')}</option>
              </Select>
            )}
          </FormField>
          <label className="flex items-center gap-2 text-ui sm:col-span-2">
            <Check checked={step.includeCitations} onChange={(e) => set(form, 'includeCitations', e.target.checked)} />{t('includeCitations')}
          </label>
        </div>
      );
    case 'deep_analysis':
      return (
        <div className="space-y-3">
          <FormField form={form} name="question" label={t('researchQuestion')} hint={t('researchHint')} required>
            {(f) => <Textarea className="min-h-16" placeholder={t('researchPlaceholder')} {...f} />}
          </FormField>
          <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
            <FormField
              form={form} name="jurisdictions" label={t('jurisdictions')}
              render={({ value, setValue, id, invalid }) => (
                <Input
                  id={id} aria-invalid={invalid || undefined} value={((value as string[]) ?? []).join(', ')}
                  onChange={(e) => setValue(e.target.value.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10) as never)}
                  placeholder={t('jurisdictionsPlaceholder')}
                />
              )}
            />
            <FormField
              form={form} name="maxSearches" label={t('maxSearches')}
              render={({ value, setValue, id }) => (
                <Input id={id} type="number" min={1} max={30} value={value as number} onChange={(e) => setValue(Math.min(30, Math.max(1, Number(e.target.value) || 8)) as never)} />
              )}
            />
          </div>
          <FormField
            form={form} name="sources" label={t('alsoSearch')}
            render={({ value, setValue }) => <SourceChecks value={value as KnowledgeSourceId[]} onChange={setValue as (v: KnowledgeSourceId[]) => void} label={sourceLabel} />}
          />
        </div>
      );
    case 'connector': {
      const list = tools.data ?? [];
      const key = step.connectorId && step.tool ? `${step.connectorId}::${step.tool}` : '';
      const chosen = list.find((x) => `${x.connectorId}::${x.tool}` === key);
      const args = step.arguments;
      return (
        <div className="space-y-3">
          <FormField
            form={form} name="tool" label={t('tool')} hint={chosen?.requiresConfirmation ? t('confirmHint') : undefined} required
            render={({ id, invalid }) => (
              <Select
                id={id} aria-invalid={invalid || undefined} className="w-full" value={key}
                onChange={(e) => { const [connectorId, tool] = e.target.value.split('::'); set(form, 'connectorId', connectorId ?? ''); set(form, 'tool', tool ?? ''); void form.trigger('tool'); }}
              >
                <option value="">{tools.isLoading ? t('loadingTools') : list.length ? t('chooseTool') : t('noTools')}</option>
                {key && !chosen && <option value={key}>{step.tool}</option>}
                {list.map((x) => <option key={`${x.connectorId}::${x.tool}`} value={`${x.connectorId}::${x.tool}`}>{x.connectorName} · {x.tool}</option>)}
              </Select>
            )}
          />
          {chosen?.description && <p className="text-xs text-fg-subtle">{chosen.description}</p>}
          <label className="flex items-center gap-2 text-ui">
            <Check checked={!!args} onChange={(e) => set(form, 'arguments', e.target.checked ? {} : undefined)} />{t('fixedArguments')}
          </label>
          {args ? (
            <FormField
              form={form} name="arguments" label={t('arguments')} hint={t('argumentsHint')}
              render={({ id }) => (
                <Textarea
                  id={id}
                  className="min-h-16 font-mono text-xs"
                  defaultValue={Object.entries(args).map(([k, v]) => `${k}=${v}`).join('\n')}
                  onBlur={(e) => set(form, 'arguments', Object.fromEntries(e.target.value.split('\n').map((l) => l.split('=')).filter((x) => x[0]?.trim()).map(([k, ...v]) => [k!.trim(), v.join('=').trim()])))}
                  placeholder={'query={{inputs.matter}}'}
                />
              )}
            />
          ) : (
            <FormField form={form} name="instructions" label={t('toolInstructions')}>
              {(f) => <Textarea className="min-h-16" maxLength={4000} placeholder={t('toolInstructionsPlaceholder')} {...f} />}
            </FormField>
          )}
        </div>
      );
    }
    case 'office_edit':
      return (
        <div className="space-y-3">
          <FormField form={form} name="instructions" label={t('editInstructions')} hint={t('editHint')} required>
            {(f) => <Textarea className="min-h-16" placeholder={t('editPlaceholder')} {...f} />}
          </FormField>
          <div className="flex flex-wrap items-end gap-4">
            {(['docx', 'xlsx', 'pptx'] as const).map((x) => {
              const on = step.fileTypes.includes(x);
              return <label key={x} className="flex items-center gap-1.5 pb-2 text-ui"><Check checked={on} onChange={() => set(form, 'fileTypes', on ? step.fileTypes.filter((y) => y !== x) : [...step.fileTypes, x])} />.{x}</label>;
            })}
            <FormField
              form={form} name="maxFiles" label={t('maxFiles')} className="w-32"
              render={({ value, setValue, id }) => (
                <Input id={id} type="number" min={1} max={10} value={value as number} onChange={(e) => setValue(Math.min(10, Math.max(1, Number(e.target.value) || 3)) as never)} />
              )}
            />
          </div>
        </div>
      );
    default:
      return null;
  }
}

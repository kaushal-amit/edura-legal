'use client';
/**
 * Phase 8 — F: editors for the new workflow step types (branch, file output, deep analysis, connector tool, office
 * edit) and the "optional step" switch every step has.
 */
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import {
  BRANCH_RULE_OPERATORS, FILE_OUTPUT_FORMATS, KNOWLEDGE_SOURCE_IDS,
  type BranchCondition, type KnowledgeSourceId, type WorkflowStep,
} from '@edura/shared';
import { Input, Select, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { Check, Field } from '@/components/vault/shared';
import { useSourceLabel } from '@/components/research/shared';

type ConnectorTool = { connectorId: string; connectorName: string; tool: string; description: string; requiresConfirmation: boolean };

export function OptionalToggle({ step, onChange }: { step: WorkflowStep; onChange: (s: WorkflowStep) => void }) {
  const t = useTranslations('workflowsP8.step');
  return (
    <label className="flex cursor-pointer items-start gap-2 border-t border-border pt-3 text-ui">
      <Check checked={!!step.optional} onChange={(e) => onChange({ ...step, optional: e.target.checked || undefined })} className="mt-0.5" />
      <span><span className="font-medium">{t('optional')}</span><span className="block text-xs text-fg-subtle">{t('optionalHint')}</span></span>
    </label>
  );
}

function StepPicker({ steps, value, onChange, exclude, label }: { steps: WorkflowStep[]; value: string; onChange: (id: string) => void; exclude: string; label: string }) {
  const t = useTranslations('workflowsP8.step');
  const idx = steps.findIndex((s) => s.id === exclude);
  return (
    <Field label={label}>
      <Select className="w-full" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('chooseStep')}</option>
        {steps.slice(0, idx < 0 ? steps.length : idx).map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.title || s.id}</option>)}
      </Select>
    </Field>
  );
}

function LaterSteps({ steps, current, selected, onChange, label }: { steps: WorkflowStep[]; current: string; selected: string[]; onChange: (ids: string[]) => void; label: string }) {
  const t = useTranslations('workflowsP8.step');
  const idx = steps.findIndex((s) => s.id === current);
  const later = steps.slice(idx + 1);
  return (
    <div>
      <div className="mb-1.5 text-xs font-medium text-fg-muted">{label}</div>
      {later.length === 0 ? <p className="text-xs text-fg-subtle">{t('noLaterSteps')}</p> : (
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
      )}
    </div>
  );
}

export function StepEditorP8({ step, onChange, steps }: { step: WorkflowStep; onChange: (s: WorkflowStep) => void; steps: WorkflowStep[] }) {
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
      const setCond = (next: BranchCondition) => onChange({ ...step, condition: next });
      return (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <StepPicker steps={steps} value={c.stepId} exclude={step.id} label={t('decideOn')} onChange={(id) => setCond({ ...c, stepId: id })} />
            <Field label={t('decideBy')}>
              <Select className="w-full" value={c.mode} onChange={(e) => setCond(e.target.value === 'model' ? { mode: 'model', stepId: c.stepId, question: '' } : { mode: 'rule', stepId: c.stepId, operator: 'contains', value: '', caseSensitive: false })}>
                <option value="model">{t('byModel')}</option>
                <option value="rule">{t('byRule')}</option>
              </Select>
            </Field>
          </div>
          {c.mode === 'model' ? (
            <Field label={t('question')} hint={t('questionHint')}>
              <Input value={c.question} maxLength={2000} onChange={(e) => setCond({ ...c, question: e.target.value })} placeholder={t('questionPlaceholder')} />
            </Field>
          ) : (
            <div className="grid grid-cols-[180px_1fr] gap-3">
              <Field label={t('operator')}>
                <Select className="w-full" value={c.operator} onChange={(e) => setCond({ ...c, operator: e.target.value as typeof c.operator })}>
                  {BRANCH_RULE_OPERATORS.map((o) => <option key={o} value={o}>{t(`operators.${o}`)}</option>)}
                </Select>
              </Field>
              {!['is_empty', 'not_empty'].includes(c.operator) && (
                <Field label={t('value')}><Input value={c.value} maxLength={2000} onChange={(e) => setCond({ ...c, value: e.target.value })} /></Field>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <LaterSteps steps={steps} current={step.id} selected={step.ifTrue} label={t('ifYes')} onChange={(ifTrue) => onChange({ ...step, ifTrue })} />
            <LaterSteps steps={steps} current={step.id} selected={step.ifFalse} label={t('ifNo')} onChange={(ifFalse) => onChange({ ...step, ifFalse })} />
          </div>
          <p className="text-xs text-fg-subtle">{t('branchHint')}</p>
        </div>
      );
    }
    case 'file_output':
      return (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('format')}>
            <Select className="w-full" value={step.format} onChange={(e) => onChange({ ...step, format: e.target.value as typeof step.format })}>
              {FILE_OUTPUT_FORMATS.map((f) => <option key={f} value={f}>{t(`formats.${f}`)}</option>)}
            </Select>
          </Field>
          <StepPicker steps={steps} value={step.fromStepId ?? ''} exclude={step.id} label={t('fromStep')} onChange={(id) => onChange({ ...step, fromStepId: id || undefined })} />
          <Field label={t('fileName')}><Input value={step.fileName ?? ''} maxLength={200} onChange={(e) => onChange({ ...step, fileName: e.target.value || undefined })} placeholder={t('fileNamePlaceholder')} /></Field>
          <Field label={t('saveTo')}>
            <Select className="w-full" value={step.saveTo} onChange={(e) => onChange({ ...step, saveTo: e.target.value as 'project' | 'none' })}>
              <option value="project">{t('saveToProject')}</option>
              <option value="none">{t('saveToMine')}</option>
            </Select>
          </Field>
          <label className="col-span-2 flex items-center gap-2 text-ui"><Check checked={step.includeCitations} onChange={(e) => onChange({ ...step, includeCitations: e.target.checked })} />{t('includeCitations')}</label>
        </div>
      );
    case 'deep_analysis':
      return (
        <div className="space-y-3">
          <Field label={t('researchQuestion')} hint={t('researchHint')}>
            <Textarea value={step.question} onChange={(e) => onChange({ ...step, question: e.target.value })} className="min-h-16" placeholder={t('researchPlaceholder')} />
          </Field>
          <div className="grid grid-cols-[1fr_140px] gap-3">
            <Field label={t('jurisdictions')}><Input value={step.jurisdictions.join(', ')} onChange={(e) => onChange({ ...step, jurisdictions: e.target.value.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10) })} placeholder="England and Wales, EU" /></Field>
            <Field label={t('maxSearches')}><Input type="number" min={1} max={30} value={step.maxSearches} onChange={(e) => onChange({ ...step, maxSearches: Math.min(30, Math.max(1, Number(e.target.value) || 8)) })} /></Field>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {KNOWLEDGE_SOURCE_IDS.map((id: KnowledgeSourceId) => {
              const on = step.sources.includes(id);
              return (
                <label key={id} className="flex cursor-pointer items-center gap-1.5 text-ui">
                  <Check checked={on} onChange={() => onChange({ ...step, sources: on ? step.sources.filter((s) => s !== id) : [...step.sources, id] })} />{sourceLabel(id)}
                </label>
              );
            })}
          </div>
        </div>
      );
    case 'connector': {
      const list = tools.data ?? [];
      const key = step.connectorId && step.tool ? `${step.connectorId}::${step.tool}` : '';
      const chosen = list.find((x) => `${x.connectorId}::${x.tool}` === key);
      const args = step.arguments;
      return (
        <div className="space-y-3">
          <Field label={t('tool')} hint={chosen?.requiresConfirmation ? t('confirmHint') : undefined}>
            <Select className="w-full" value={key} onChange={(e) => { const [connectorId, tool] = e.target.value.split('::'); onChange({ ...step, connectorId: connectorId ?? '', tool: tool ?? '' }); }}>
              <option value="">{tools.isLoading ? t('loadingTools') : list.length ? t('chooseTool') : t('noTools')}</option>
              {key && !chosen && <option value={key}>{step.tool}</option>}
              {list.map((x) => <option key={`${x.connectorId}::${x.tool}`} value={`${x.connectorId}::${x.tool}`}>{x.connectorName} · {x.tool}</option>)}
            </Select>
          </Field>
          {chosen?.description && <p className="text-xs text-fg-subtle">{chosen.description}</p>}
          <label className="flex items-center gap-2 text-ui">
            <Check checked={!!args} onChange={(e) => onChange({ ...step, arguments: e.target.checked ? {} : undefined })} />{t('fixedArguments')}
          </label>
          {args ? (
            <Field label={t('arguments')} hint={t('argumentsHint')}>
              <Textarea
                className="min-h-16 font-mono text-xs"
                defaultValue={Object.entries(args).map(([k, v]) => `${k}=${v}`).join('\n')}
                onBlur={(e) => onChange({ ...step, arguments: Object.fromEntries(e.target.value.split('\n').map((l) => l.split('=')).filter((x) => x[0]?.trim()).map(([k, ...v]) => [k!.trim(), v.join('=').trim()])) })}
                placeholder={'query={{inputs.matter}}'}
              />
            </Field>
          ) : (
            <Field label={t('toolInstructions')}><Textarea value={step.instructions} onChange={(e) => onChange({ ...step, instructions: e.target.value })} className="min-h-16" placeholder={t('toolInstructionsPlaceholder')} /></Field>
          )}
        </div>
      );
    }
    case 'office_edit':
      return (
        <div className="space-y-3">
          <Field label={t('editInstructions')} hint={t('editHint')}>
            <Textarea value={step.instructions} onChange={(e) => onChange({ ...step, instructions: e.target.value })} className="min-h-16" placeholder={t('editPlaceholder')} />
          </Field>
          <div className="flex flex-wrap items-center gap-4">
            {(['docx', 'xlsx', 'pptx'] as const).map((f) => {
              const on = step.fileTypes.includes(f);
              return <label key={f} className="flex items-center gap-1.5 text-ui"><Check checked={on} onChange={() => onChange({ ...step, fileTypes: on ? step.fileTypes.filter((x) => x !== f) : [...step.fileTypes, f] })} />.{f}</label>;
            })}
            <Field label={t('maxFiles')} className="w-32"><Input type="number" min={1} max={10} value={step.maxFiles} onChange={(e) => onChange({ ...step, maxFiles: Math.min(10, Math.max(1, Number(e.target.value) || 3)) })} /></Field>
          </div>
        </div>
      );
    default:
      return null;
  }
}

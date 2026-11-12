'use client';
import { useTranslations } from 'next-intl';
import { KNOWLEDGE_SOURCE_IDS, MODEL_TIERS, type KnowledgeSourceId, type ModelTier, type WorkflowStep } from '@edura/shared';
import { Input, Select, Textarea } from '@/components/ui';
import { ColumnListEditor } from '@/components/grid/ColumnEditor';
import { Check, Field, useModelTierLabels } from '@/components/vault/shared';
import { useSourceLabel } from '@/components/research/shared';
import { OptionalToggle, StepEditorP8 } from './StepEditorP8'; // Phase 8 — F

/** Type-specific fields for one workflow step. */
export function StepEditor({ step, onChange, steps = [] }: { step: WorkflowStep; onChange: (s: WorkflowStep) => void; steps?: WorkflowStep[] }) {
  const t = useTranslations('workflowsL.step');
  const sourceLabel = useSourceLabel();
  const modelTierLabels = useModelTierLabels();
  return (
    <div className="space-y-3">
      <Field label={t('stepTitle')}>
        <Input value={step.title} maxLength={200} onChange={(e) => onChange({ ...step, title: e.target.value })} />
      </Field>

      {step.type === 'input' && (
        <div className="grid grid-cols-[1fr_180px] gap-3">
          <Field label={t('questionToAsk')} hint={t('questionHint')}>
            <Textarea value={step.prompt} onChange={(e) => onChange({ ...step, prompt: e.target.value })} placeholder={t('questionPlaceholder')} className="min-h-16" />
          </Field>
          <Field label={t('answerWith')}>
            <Select className="w-full" value={step.accept} onChange={(e) => onChange({ ...step, accept: e.target.value as 'text' | 'files' })}>
              <option value="text">{t('text')}</option>
              <option value="files">{t('documents')}</option>
            </Select>
          </Field>
        </div>
      )}

      {step.type === 'retrieve' && (
        <>
          <Field label={t('whatToLookFor')}>
            <Textarea value={step.query} onChange={(e) => onChange({ ...step, query: e.target.value })} placeholder={t('lookForPlaceholder')} className="min-h-16" />
          </Field>
          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-muted">{t('alsoSearch')}</div>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {KNOWLEDGE_SOURCE_IDS.map((id: KnowledgeSourceId) => {
                const on = step.sources.includes(id);
                return (
                  <label key={id} className="flex cursor-pointer items-center gap-1.5 text-ui">
                    <Check checked={on} onChange={() => onChange({ ...step, sources: on ? step.sources.filter((s) => s !== id) : [...step.sources, id] })} />
                    {sourceLabel(id)}
                  </label>
                );
              })}
            </div>
            <p className="mt-1.5 text-xs text-fg-subtle">{t('alwaysSearched')}</p>
          </div>
        </>
      )}

      {step.type === 'llm' && (
        <div className="grid grid-cols-[1fr_180px] gap-3">
          <Field label={t('instructions')}>
            <Textarea value={step.prompt} onChange={(e) => onChange({ ...step, prompt: e.target.value })} placeholder={t('llmPlaceholder')} className="min-h-24" />
          </Field>
          <Field label={t('model')} hint={modelTierLabels[step.modelTier].hint}>
            <Select className="w-full" value={step.modelTier} onChange={(e) => onChange({ ...step, modelTier: e.target.value as ModelTier })}>
              {MODEL_TIERS.map((t) => <option key={t} value={t}>{modelTierLabels[t].label}</option>)}
            </Select>
          </Field>
        </div>
      )}

      {step.type === 'grid' && (
        <div>
          <div className="mb-1.5 text-xs font-medium text-fg-muted">{t('columnsHint')}</div>
          <ColumnListEditor columns={step.columns} onChange={(columns) => onChange({ ...step, columns })} />
        </div>
      )}

      {step.type === 'checkpoint' && (
        <Field label={t('reviewerInstructions')} hint={t('reviewerHint')}>
          <Textarea value={step.instructions} onChange={(e) => onChange({ ...step, instructions: e.target.value })} placeholder={t('checkpointPlaceholder')} className="min-h-16" />
        </Field>
      )}

      {step.type === 'draft' && (
        <>
          <Field label={t('whatToDraft')}>
            <Textarea value={step.prompt} onChange={(e) => onChange({ ...step, prompt: e.target.value })} placeholder={t('draftPlaceholder')} className="min-h-20" />
          </Field>
          <Field label={t('template')} hint={t('templateHint')}>
            <Textarea value={step.template ?? ''} onChange={(e) => onChange({ ...step, template: e.target.value || undefined })} placeholder={t('templatePlaceholder')} className="min-h-20 font-mono text-xs" />
          </Field>
        </>
      )}
      {/* Phase 8 — F: the new step types, and "optional" for every step. */}
      <StepEditorP8 step={step} onChange={onChange} steps={steps} />
      <OptionalToggle step={step} onChange={onChange} />
    </div>
  );
}

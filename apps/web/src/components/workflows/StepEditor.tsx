'use client';
import { useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type { UseFormReturn } from 'react-hook-form';
import { KNOWLEDGE_SOURCE_IDS, MODEL_TIERS, type KnowledgeSourceId, type ModelTier, type WorkflowStep } from '@edura/shared';
import { Input, Select, Textarea } from '@/components/ui';
import { FormField, useZodForm } from '@/components/ui/form';
import { ColumnListEditor } from '@/components/grid/ColumnEditor';
import { Check, useModelTierLabels } from '@/components/vault/shared';
import { useSourceLabel } from '@/components/research/shared';
import { OptionalToggle, StepEditorP8 } from './StepEditorP8'; // Phase 8 — F

// Per-type required fields and limits, mirroring WorkflowStepSchema / BranchConditionSchema in @edura/shared (the
// API only checks types; the "required" rules are the builder's own, the same ones stepProblem() reports).
const title = z.string().trim().min(1).max(200);
const required = z.string().trim().min(1);
const choose = z.string().min(1, { message: 'validation.choose' });
const stepFormSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('input'), title, prompt: required }).passthrough(),
  z.object({ type: z.literal('retrieve'), title, query: required }).passthrough(),
  z.object({ type: z.literal('llm'), title, prompt: required }).passthrough(),
  z.object({ type: z.literal('grid'), title }).passthrough(),
  z.object({ type: z.literal('checkpoint'), title, instructions: required }).passthrough(),
  z.object({ type: z.literal('draft'), title, prompt: required }).passthrough(),
  z.object({
    type: z.literal('branch'), title,
    condition: z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('model'), stepId: choose.max(80), question: z.string().trim().min(3).max(2000) }).passthrough(),
      z.object({ mode: z.literal('rule'), stepId: choose.max(80), value: z.string().max(2000) }).passthrough(),
    ]),
    ifTrue: z.array(z.string()).max(50), ifFalse: z.array(z.string()).max(50),
  }).passthrough(),
  z.object({ type: z.literal('file_output'), title, fileName: z.string().max(200).optional() }).passthrough(),
  z.object({
    type: z.literal('deep_analysis'), title, question: required,
    jurisdictions: z.array(z.string().max(80)).max(10), maxSearches: z.number().int().min(1).max(30),
  }).passthrough(),
  z.object({ type: z.literal('connector'), title, tool: choose.max(200), instructions: z.string().max(4000) }).passthrough(),
  z.object({ type: z.literal('office_edit'), title, instructions: required, maxFiles: z.number().int().min(1).max(10) }).passthrough(),
]).superRefine((s, ctx) => {
  if (s.type === 'branch' && s.ifTrue.length + s.ifFalse.length === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ifTrue'], message: 'validation.chooseAtLeastOne' });
}) as unknown as z.ZodType<WorkflowStep, z.ZodTypeDef, WorkflowStep>;

export type StepForm = UseFormReturn<WorkflowStep, unknown, WorkflowStep>;

/** Optional text fields the API stores as "absent" rather than empty. */
function normalize(s: WorkflowStep): WorkflowStep {
  const next = structuredClone(s) as WorkflowStep & { template?: string; fileName?: string; fromStepId?: string };
  if (next.type === 'draft' && !next.template) delete next.template;
  if (next.type === 'file_output' && !next.fileName) delete next.fileName;
  if (next.type === 'file_output' && !next.fromStepId) delete next.fromStepId;
  return next;
}

/**
 * Type-specific fields for one workflow step: a react-hook-form + zod form whose every change is passed straight
 * to the builder (`onChange`), which still owns the definition and the save. `validate` is bumped by the builder
 * when a save is blocked, so the step shows its field errors.
 */
export function StepEditor({ step, onChange, steps = [], validate = 0 }: {
  step: WorkflowStep; onChange: (s: WorkflowStep) => void; steps?: WorkflowStep[]; validate?: number;
}) {
  const t = useTranslations('workflowsL.step');
  const sourceLabel = useSourceLabel();
  const modelTierLabels = useModelTierLabels();
  const form = useZodForm(stepFormSchema, { defaultValues: step as never }) as StepForm;
  const emitted = useRef(step);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Form → builder: every edit (not resets) goes up as a new step object.
  useEffect(() => {
    const sub = form.watch((_v, { name }) => {
      if (!name) return;
      // A field showing an error re-checks as it is edited, so the message clears as soon as it is fixed.
      if (Object.keys(form.formState.errors).length) void form.trigger();
      const next = normalize(form.getValues());
      emitted.current = next;
      onChangeRef.current(next);
    });
    return () => sub.unsubscribe();
  }, [form]);
  // Builder → form: a step replaced from outside (AI assistant, redraft) resets the form.
  useEffect(() => {
    if (step !== emitted.current) { emitted.current = step; form.reset(step); }
  }, [step, form]);
  // A blocked save shows this step's errors (also when the editor first opens because of it).
  useEffect(() => { if (validate) void form.trigger(); }, [validate, form]);

  const s = form.watch() as WorkflowStep;

  return (
    <div className="space-y-3">
      <FormField form={form} name="title" label={t('stepTitle')} required>
        {(f) => <Input maxLength={200} {...f} />}
      </FormField>

      {s.type === 'input' && (
        <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
          <FormField form={form} name="prompt" label={t('questionToAsk')} hint={t('questionHint')} required>
            {(f) => <Textarea placeholder={t('questionPlaceholder')} className="min-h-16" {...f} />}
          </FormField>
          <FormField form={form} name="accept" label={t('answerWith')}>
            {(f) => (
              <Select className="w-full" {...f}>
                <option value="text">{t('text')}</option>
                <option value="files">{t('documents')}</option>
              </Select>
            )}
          </FormField>
        </div>
      )}

      {s.type === 'retrieve' && (
        <>
          <FormField form={form} name="query" label={t('whatToLookFor')} required>
            {(f) => <Textarea placeholder={t('lookForPlaceholder')} className="min-h-16" {...f} />}
          </FormField>
          <FormField
            form={form} name="sources" label={t('alsoSearch')} hint={t('alwaysSearched')}
            render={({ value, setValue }) => <SourceChecks value={value as KnowledgeSourceId[]} onChange={setValue as (v: KnowledgeSourceId[]) => void} label={sourceLabel} />}
          />
        </>
      )}

      {s.type === 'llm' && (
        <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
          <FormField form={form} name="prompt" label={t('instructions')} required>
            {(f) => <Textarea placeholder={t('llmPlaceholder')} className="min-h-24" {...f} />}
          </FormField>
          <FormField form={form} name="modelTier" label={t('model')} hint={modelTierLabels[s.modelTier as ModelTier].hint}>
            {(f) => (
              <Select className="w-full" {...f}>
                {MODEL_TIERS.map((m) => <option key={m} value={m}>{modelTierLabels[m].label}</option>)}
              </Select>
            )}
          </FormField>
        </div>
      )}

      {s.type === 'grid' && (
        <FormField
          form={form} name="columns" label={t('columnsHint')}
          render={({ value, setValue }) => <ColumnListEditor columns={value as never} onChange={(columns) => setValue(columns as never)} />}
        />
      )}

      {s.type === 'checkpoint' && (
        <FormField form={form} name="instructions" label={t('reviewerInstructions')} hint={t('reviewerHint')} required>
          {(f) => <Textarea placeholder={t('checkpointPlaceholder')} className="min-h-16" {...f} />}
        </FormField>
      )}

      {s.type === 'draft' && (
        <>
          <FormField form={form} name="prompt" label={t('whatToDraft')} required>
            {(f) => <Textarea placeholder={t('draftPlaceholder')} className="min-h-20" {...f} />}
          </FormField>
          <FormField form={form} name="template" label={t('template')} hint={t('templateHint')}>
            {(f) => <Textarea placeholder={t('templatePlaceholder')} className="min-h-20 font-mono text-xs" {...f} />}
          </FormField>
        </>
      )}
      {/* Phase 8 — F: the new step types, and "optional" for every step. */}
      <StepEditorP8 form={form} step={s} steps={steps} />
      <OptionalToggle form={form} />
    </div>
  );
}

/** Knowledge-source checkboxes (retrieve and deep-analysis steps). */
export function SourceChecks({ value, onChange, label }: { value: KnowledgeSourceId[]; onChange: (v: KnowledgeSourceId[]) => void; label: (id: KnowledgeSourceId) => string }) {
  const list = value ?? [];
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
      {KNOWLEDGE_SOURCE_IDS.map((id: KnowledgeSourceId) => {
        const on = list.includes(id);
        return (
          <label key={id} className="flex cursor-pointer items-center gap-1.5 text-ui">
            <Check checked={on} onChange={() => onChange(on ? list.filter((x) => x !== id) : [...list, id])} />
            {label(id)}
          </label>
        );
      })}
    </div>
  );
}

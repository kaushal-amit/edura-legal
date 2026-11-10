'use client';
import { KNOWLEDGE_SOURCE_IDS, MODEL_TIERS, type KnowledgeSourceId, type ModelTier, type WorkflowStep } from '@edura/shared';
import { Input, Textarea } from '@/components/ui';
import { ColumnListEditor } from '@/components/grid/ColumnEditor';
import { Check, Field, MODEL_TIER_LABELS, Select } from '@/components/vault/shared';
import { SOURCE_LABELS } from './meta';

/** Type-specific fields for one workflow step. */
export function StepEditor({ step, onChange }: { step: WorkflowStep; onChange: (s: WorkflowStep) => void }) {
  return (
    <div className="space-y-3">
      <Field label="Step title">
        <Input value={step.title} maxLength={200} onChange={(e) => onChange({ ...step, title: e.target.value })} />
      </Field>

      {step.type === 'input' && (
        <div className="grid grid-cols-[1fr_180px] gap-3">
          <Field label="Question to ask" hint="Shown to the person running the workflow.">
            <Textarea value={step.prompt} onChange={(e) => onChange({ ...step, prompt: e.target.value })} placeholder="e.g. Which party do you represent?" className="min-h-16" />
          </Field>
          <Field label="Answer with">
            <Select value={step.accept} onChange={(e) => onChange({ ...step, accept: e.target.value as 'text' | 'files' })}>
              <option value="text">Text</option>
              <option value="files">Documents</option>
            </Select>
          </Field>
        </div>
      )}

      {step.type === 'retrieve' && (
        <>
          <Field label="What to look for">
            <Textarea value={step.query} onChange={(e) => onChange({ ...step, query: e.target.value })} placeholder="e.g. Limitation of liability and indemnity clauses" className="min-h-16" />
          </Field>
          <div>
            <div className="mb-1.5 text-xs font-medium text-fg-muted">Also search public sources</div>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {KNOWLEDGE_SOURCE_IDS.map((id: KnowledgeSourceId) => {
                const on = step.sources.includes(id);
                return (
                  <label key={id} className="flex cursor-pointer items-center gap-1.5 text-[13px]">
                    <Check checked={on} onChange={() => onChange({ ...step, sources: on ? step.sources.filter((s) => s !== id) : [...step.sources, id] })} />
                    {SOURCE_LABELS[id]}
                  </label>
                );
              })}
            </div>
            <p className="mt-1.5 text-xs text-fg-subtle">The documents chosen at run time are always searched.</p>
          </div>
        </>
      )}

      {step.type === 'llm' && (
        <div className="grid grid-cols-[1fr_180px] gap-3">
          <Field label="Instructions">
            <Textarea value={step.prompt} onChange={(e) => onChange({ ...step, prompt: e.target.value })} placeholder="e.g. Identify every clause that departs from our standard position and explain the risk." className="min-h-24" />
          </Field>
          <Field label="Model" hint={MODEL_TIER_LABELS[step.modelTier].hint}>
            <Select value={step.modelTier} onChange={(e) => onChange({ ...step, modelTier: e.target.value as ModelTier })}>
              {MODEL_TIERS.map((t) => <option key={t} value={t}>{MODEL_TIER_LABELS[t].label}</option>)}
            </Select>
          </Field>
        </div>
      )}

      {step.type === 'grid' && (
        <div>
          <div className="mb-1.5 text-xs font-medium text-fg-muted">Columns: one question asked of every document</div>
          <ColumnListEditor columns={step.columns} onChange={(columns) => onChange({ ...step, columns })} />
        </div>
      )}

      {step.type === 'checkpoint' && (
        <Field label="Instructions for the reviewer" hint="The run pauses here until someone responds.">
          <Textarea value={step.instructions} onChange={(e) => onChange({ ...step, instructions: e.target.value })} placeholder="e.g. Confirm the issues list is complete before the memo is drafted." className="min-h-16" />
        </Field>
      )}

      {step.type === 'draft' && (
        <>
          <Field label="What to draft">
            <Textarea value={step.prompt} onChange={(e) => onChange({ ...step, prompt: e.target.value })} placeholder="e.g. A client memo summarising the key risks, with recommendations." className="min-h-20" />
          </Field>
          <Field label="Template or outline (optional)" hint="Headings or boilerplate the draft should follow.">
            <Textarea value={step.template ?? ''} onChange={(e) => onChange({ ...step, template: e.target.value || undefined })} placeholder={'1. Background\n2. Key findings\n3. Recommendations'} className="min-h-20 font-mono text-xs" />
          </Field>
        </>
      )}
    </div>
  );
}

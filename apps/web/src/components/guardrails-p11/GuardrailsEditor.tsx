'use client';
// Phase 11 — B5: guardrail configuration for a custom agent, a workflow, or the workspace defaults (Settings).
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';
import {
  DLP_DETECTORS, GUARDRAIL_KINDS, GUARDRAIL_POLICIES, GuardrailConfigSchema,
  type GuardrailConfig, type GuardrailKind, type GuardrailPolicyDTO, type GuardrailValidator,
} from '@edura/shared';
import {
  Badge, Button, Card, Checkbox, EmptyState, ErrorState, Input, Menu, MenuContent, MenuItem, MenuTrigger, Select, Skeleton, Switch, Textarea,
} from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { guardrailPath, qualityKeys, useGuardrailPolicy, type GuardrailTarget } from './hooks';

type Values = z.input<typeof GuardrailConfigSchema>;
type F = UseFormReturn<Values, unknown, GuardrailConfig>;

export const POLICY_TONE = { warn: 'caution', retry: 'info', block: 'negative' } as const;

function newValidator(kind: GuardrailKind, taken: Set<string>): GuardrailValidator {
  let id: string = kind;
  for (let n = 2; taken.has(id); n++) id = `${kind}-${n}`;
  const base = { id, enabled: true, policy: 'warn' as const };
  switch (kind) {
    case 'citation_coverage': return { ...base, kind, threshold: 0.8 };
    case 'unsupported_citations': return { ...base, kind, maxUnsupported: 0, countPartial: false };
    case 'pii': return { ...base, kind, detectors: [] };
    case 'required_sections': return { ...base, kind, sections: [], fromTemplate: true };
    case 'length': return { ...base, kind, maxWords: 2000 };
    case 'banned_phrases': return { ...base, kind, phrases: [], patterns: [] };
    case 'llm_judge': return { ...base, kind, criteria: '', minScore: 3 };
  }
}

/** Loads and edits the guardrails of a target (or the workspace defaults). */
export function GuardrailsPanel({ target }: { target: GuardrailTarget }) {
  const q = useGuardrailPolicy(target);
  const qc = useQueryClient();
  if (q.isLoading) return <div className="space-y-3"><Skeleton className="h-28 w-full rounded-lg" /><Skeleton className="h-40 w-full rounded-lg" /></div>;
  if (q.isError || !q.data) return <ErrorState description={errorMessage(q.error)} onRetry={() => void q.refetch()} />;
  return (
    <GuardrailsEditor
      key={q.data.updatedAt ?? 'new'}
      policy={q.data}
      target={target}
      onSaved={(p) => qc.setQueryData(qualityKeys.policy(target), p)}
    />
  );
}

function GuardrailsEditor({ policy, target, onSaved }: { policy: GuardrailPolicyDTO; target: GuardrailTarget; onSaved: (p: GuardrailPolicyDTO) => void }) {
  const t = useTranslations('guardrailsP11');
  const form = useZodForm(GuardrailConfigSchema, { defaultValues: policy.config as Values }) as unknown as F;
  const readOnly = !policy.canEdit;
  const validators = (form.watch('validators') ?? []) as GuardrailValidator[];
  const inherit = form.watch('inheritDefaults');
  const enabled = form.watch('enabled');
  const setValidators = (next: GuardrailValidator[]) => form.setValue('validators', next as Values['validators'], { shouldDirty: true });
  const ownIds = new Set(validators.map((v) => v.id));

  const save = useMutation({
    mutationFn: (c: GuardrailConfig) => api.put<GuardrailPolicyDTO>(guardrailPath(target), c),
    onSuccess: (p) => { onSaved(p); toast.success(t('saved')); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  return (
    <Form form={form} onSubmit={(v) => save.mutate(v)} className="space-y-4">
      <Card className="space-y-4 p-5">
        <div>
          <h2 className="flex items-center gap-2 font-display text-base"><ShieldCheck className="h-4 w-4" aria-hidden />{target ? t('title') : t('defaultsTitle')}</h2>
          <p className="mt-1 text-sm text-fg-muted">{target ? t('hint') : t('defaultsHint')}</p>
          {readOnly && <p className="mt-2 text-xs text-fg-subtle">{t('readOnly')}</p>}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField form={form} name="enabled" label={t('enabled')} hint={t('enabledHint')} render={({ value, setValue, id }) => (
            <Switch id={id} checked={!!value} disabled={readOnly} onCheckedChange={(c) => setValue(c)} />
          )} />
          <FormField form={form} name="scope" label={t('scope')} hint={t('scopeHint')}>
            {(f) => (
              <Select {...f} disabled={readOnly} className="w-full">
                <option value="deliverable">{t('scopeDeliverable')}</option>
                <option value="every_step">{t('scopeEveryStep')}</option>
              </Select>
            )}
          </FormField>
          {target && (
            <FormField form={form} name="inheritDefaults" label={t('inherit')} hint={t('inheritHint')} render={({ value, setValue, id }) => (
              <Switch id={id} checked={!!value} disabled={readOnly} onCheckedChange={(c) => setValue(c)} />
            )} />
          )}
        </div>
      </Card>

      {target && inherit && enabled && policy.defaults.enabled && policy.defaults.validators.length > 0 && (
        <Card className="p-4">
          <h3 className="eyebrow mb-2">{t('fromDefaults')}</h3>
          <ul className="flex flex-wrap gap-1.5">
            {policy.defaults.validators.filter((v) => v.enabled).map((v) => (
              <li key={v.id}>
                <Badge tone={ownIds.has(v.id) ? 'neutral' : POLICY_TONE[v.policy]} className={ownIds.has(v.id) ? 'line-through' : undefined}>
                  {t(`kind.${v.kind}`)} · {t(`policy.${v.policy}`)}
                </Badge>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-fg-subtle">{t('fromDefaultsHint')}</p>
        </Card>
      )}

      <section aria-label={t('checks')} className="space-y-3">
        <h3 className="eyebrow">{t('checks')}</h3>
        {validators.length === 0 && <EmptyState compact title={t('noChecks')} description={t('noChecksHint')} />}
        {validators.map((v, i) => (
          <ValidatorCard key={`${v.kind}-${i}`} form={form} index={i} v={v} readOnly={readOnly}
            onRemove={() => setValidators(validators.filter((_, j) => j !== i))} />
        ))}
      </section>

      <FormRootError form={form} />
      {!readOnly && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Menu>
            <MenuTrigger asChild>
              <Button type="button" variant="secondary" disabled={validators.length >= 20}><Plus className="h-4 w-4" aria-hidden />{t('addCheck')}</Button>
            </MenuTrigger>
            <MenuContent>
              {GUARDRAIL_KINDS.map((k) => (
                <MenuItem key={k} onSelect={() => setValidators([...validators, newValidator(k, ownIds)])}>
                  <span className="flex flex-col">
                    <span>{t(`kind.${k}`)}</span>
                    <span className="text-xs text-fg-subtle">{t(`kindHint.${k}`)}</span>
                  </span>
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
          <SubmitButton form={form} loading={save.isPending}>{t('save')}</SubmitButton>
        </div>
      )}
    </Form>
  );
}

/** One validator: policy, on/off, and the settings of its kind. */
function ValidatorCard({ form, index, v, readOnly, onRemove }: { form: F; index: number; v: GuardrailValidator; readOnly: boolean; onRemove: () => void }) {
  const t = useTranslations('guardrailsP11');
  const td = useTranslations('securityL.dlp.detectorLabels');
  const n = (field: string) => `validators.${index}.${field}` as never;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{t(`kind.${v.kind}`)}</span>
            <Badge tone={POLICY_TONE[v.policy]}>{t(`policy.${v.policy}`)}</Badge>
            {!v.enabled && <Badge>{t('off')}</Badge>}
          </div>
          <p className="mt-0.5 text-xs text-fg-subtle">{t(`kindHint.${v.kind}`)}</p>
        </div>
        {!readOnly && (
          <Button type="button" size="sm" variant="ghost" onClick={onRemove} aria-label={t('remove', { name: t(`kind.${v.kind}`) })}>
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
          </Button>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField form={form} name={n('policy')} label={t('policyLabel')} hint={t(`policyHint.${v.policy}`)}>
          {(f) => (
            <Select {...f} disabled={readOnly} className="w-full">
              {GUARDRAIL_POLICIES.map((p) => <option key={p} value={p}>{t(`policy.${p}`)}</option>)}
            </Select>
          )}
        </FormField>
        <FormField form={form} name={n('enabled')} label={t('checkOn')} render={({ value, setValue, id }) => (
          <Switch id={id} checked={!!value} disabled={readOnly} onCheckedChange={(c) => setValue(c as never)} />
        )} />

        {v.kind === 'citation_coverage' && (
          <FormField form={form} name={n('threshold')} label={t('threshold')} hint={t('thresholdHint')} render={({ value, setValue, id, invalid }) => (
            <Input id={id} type="number" inputMode="numeric" min={0} max={100} step={5} disabled={readOnly} aria-invalid={invalid || undefined}
              className="text-base sm:text-ui" value={Math.round(Number(value ?? 0) * 100)} onChange={(e) => setValue((Math.min(100, Math.max(0, Number(e.target.value) || 0)) / 100) as never)} />
          )} />
        )}
        {v.kind === 'unsupported_citations' && (
          <>
            <NumberField form={form} name={n('maxUnsupported')} label={t('maxUnsupported')} hint={t('maxUnsupportedHint')} min={0} max={50} readOnly={readOnly} />
            <FormField form={form} name={n('countPartial')} label={t('countPartial')} render={({ value, setValue, id }) => (
              <Switch id={id} checked={!!value} disabled={readOnly} onCheckedChange={(c) => setValue(c as never)} />
            )} />
          </>
        )}
        {v.kind === 'pii' && (
          <FormField form={form} name={n('detectors')} label={t('detectors')} hint={t('detectorsHint')} className="sm:col-span-2" render={({ value, setValue }) => {
            const list = (value as unknown as string[]) ?? [];
            return (
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {DLP_DETECTORS.map((d) => (
                  <label key={d} className="flex min-h-9 items-center gap-2 text-ui sm:min-h-0">
                    <Checkbox checked={list.includes(d)} disabled={readOnly}
                      onCheckedChange={(c) => setValue((c ? [...list, d] : list.filter((x) => x !== d)) as never)} />
                    {td(d)}
                  </label>
                ))}
              </div>
            );
          }} />
        )}
        {v.kind === 'required_sections' && (
          <>
            <LinesField form={form} name={n('sections')} label={t('sections')} hint={t('sectionsHint')} readOnly={readOnly} />
            <FormField form={form} name={n('fromTemplate')} label={t('fromTemplate')} hint={t('fromTemplateHint')} render={({ value, setValue, id }) => (
              <Switch id={id} checked={!!value} disabled={readOnly} onCheckedChange={(c) => setValue(c as never)} />
            )} />
          </>
        )}
        {v.kind === 'length' && (
          <>
            <NumberField form={form} name={n('minWords')} label={t('minWords')} min={0} max={200000} readOnly={readOnly} optional />
            <NumberField form={form} name={n('maxWords')} label={t('maxWords')} min={1} max={200000} readOnly={readOnly} optional />
          </>
        )}
        {v.kind === 'banned_phrases' && (
          <>
            <LinesField form={form} name={n('phrases')} label={t('phrases')} hint={t('phrasesHint')} readOnly={readOnly} />
            <LinesField form={form} name={n('patterns')} label={t('patterns')} hint={t('patternsHint')} readOnly={readOnly} mono />
          </>
        )}
        {v.kind === 'llm_judge' && (
          <>
            <FormField form={form} name={n('criteria')} label={t('criteria')} hint={t('criteriaHint')} required className="sm:col-span-2">
              {(f) => <Textarea {...f} rows={3} disabled={readOnly} className="text-base sm:text-ui" placeholder={t('criteriaPlaceholder')} />}
            </FormField>
            <NumberField form={form} name={n('minScore')} label={t('minScore')} hint={t('minScoreHint')} min={1} max={5} readOnly={readOnly} />
          </>
        )}
      </div>
    </Card>
  );
}

function NumberField({ form, name, label, hint, min, max, readOnly, optional }: {
  form: F; name: never; label: string; hint?: string; min: number; max: number; readOnly: boolean; optional?: boolean;
}) {
  return (
    <FormField form={form} name={name} label={label} hint={hint} render={({ value, setValue, id, invalid }) => (
      <Input id={id} type="number" inputMode="numeric" min={min} max={max} disabled={readOnly} aria-invalid={invalid || undefined} className="text-base sm:text-ui"
        value={value === undefined || value === null ? '' : String(value)}
        onChange={(e) => {
          const raw = e.target.value.trim();
          if (!raw) { setValue((optional ? undefined : min) as never); return; }
          setValue(Math.round(Number(raw)) as never);
        }} />
    )} />
  );
}

/** A list of strings edited one per line (blank lines are dropped). */
function LinesField({ form, name, label, hint, readOnly, mono }: { form: F; name: never; label: string; hint?: string; readOnly: boolean; mono?: boolean }) {
  return (
    <FormField form={form} name={name} label={label} hint={hint} render={({ value, setValue, id, invalid }) => (
      <LinesInput id={id} value={(value as unknown as string[]) ?? []} onChange={(l) => setValue(l as never)} readOnly={readOnly} invalid={invalid} mono={mono} />
    )} />
  );
}

function LinesInput({ id, value, onChange, readOnly, invalid, mono }: { id: string; value: string[]; onChange: (l: string[]) => void; readOnly: boolean; invalid: boolean; mono?: boolean }) {
  const [text, setText] = useState(value.join('\n'));
  return (
    <Textarea id={id} rows={3} disabled={readOnly} aria-invalid={invalid || undefined} value={text}
      className={(mono ? 'font-mono ' : '') + 'text-base sm:text-ui'}
      onChange={(e) => { setText(e.target.value); onChange(e.target.value.split('\n').map((s) => s.trim()).filter(Boolean)); }} />
  );
}

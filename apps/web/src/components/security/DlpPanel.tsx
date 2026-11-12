'use client';
// Phase 5 — data-loss prevention: mode, detectors, custom patterns, scope, allow list and a live preview.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { useFieldArray } from 'react-hook-form';
import { FlaskConical, Plus, Trash2 } from 'lucide-react';
import {
  DLP_DETECTORS, DLP_MODES,
  type DlpDetector, type DlpPolicyDTO, type DlpTestResultDTO, type UpdateDlpPolicyInput,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, ErrorState, Input, Skeleton, Switch, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, translateMessage, useZodForm } from '@/components/ui/form';
import { SettingsSection } from '@/components/ui';

// Mirrors UpdateDlpPolicySchema / DlpCustomPatternSchema. A pattern row left completely blank is dropped on save.
const policySchema = z.object({
  mode: z.enum(DLP_MODES),
  detectors: z.array(z.enum(DLP_DETECTORS)).max(DLP_DETECTORS.length),
  customPatterns: z.array(z.object({ name: z.string(), pattern: z.string() }).superRefine((p, ctx) => {
    if (!p.name.trim() && !p.pattern) return;
    const name = p.name.trim();
    if (!name) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['name'], message: 'validation.required' });
    else if (name.length > 40) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'string', maximum: 40, inclusive: true, path: ['name'] });
    else if (!/^[A-Za-z][A-Za-z0-9_ -]*$/.test(name)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['name'], message: 'validation.patternName' });
    if (!p.pattern) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pattern'], message: 'validation.required' });
    else if (p.pattern.length > 300) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'string', maximum: 300, inclusive: true, path: ['pattern'] });
  })).max(20),
  scope: z.object({ prompts: z.boolean(), sources: z.boolean(), uploads: z.boolean(), exports: z.boolean() }),
  allowText: z.string().superRefine((s, ctx) => {
    const lines = s.split(/\n+/).map((x) => x.trim()).filter(Boolean);
    if (lines.length > 200) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'array', maximum: 200, inclusive: true });
    else if (lines.some((l) => l.length > 200)) ctx.addIssue({ code: z.ZodIssueCode.too_big, type: 'string', maximum: 200, inclusive: true });
  }),
});
type PolicyForm = z.input<typeof policySchema>;

const fromDTO = (p: DlpPolicyDTO): PolicyForm => ({
  mode: p.mode, detectors: p.detectors, customPatterns: p.customPatterns.map((c) => ({ name: c.name, pattern: c.pattern })),
  scope: { prompts: !!p.scope.prompts, sources: !!p.scope.sources, uploads: !!p.scope.uploads, exports: !!p.scope.exports },
  allowText: p.allowList.join('\n'),
});
const toInput = (f: PolicyForm): UpdateDlpPolicyInput => ({
  mode: f.mode, detectors: f.detectors, customPatterns: f.customPatterns.filter((p) => p.name.trim() && p.pattern),
  scope: f.scope, allowList: f.allowText.split(/\n+/).map((s) => s.trim()).filter(Boolean),
});

export function DlpPanel() {
  const t = useTranslations('securityL.dlp');
  const q = useQuery({ queryKey: ['security', 'dlp'], queryFn: () => api.get<DlpPolicyDTO>('/security/dlp') });
  if (q.isLoading) return <Skeleton className="h-96 rounded-lg" />;
  if (q.isError || !q.data) return <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  return <DlpPolicyForm policy={q.data} />;
}

function DlpPolicyForm({ policy }: { policy: DlpPolicyDTO }) {
  const t = useTranslations('securityL.dlp');
  const tv = useTranslations('validation') as unknown as (key: string) => string;
  const qc = useQueryClient();
  const form = useZodForm(policySchema, { defaultValues: fromDTO(policy) });
  const patterns = useFieldArray({ control: form.control, name: 'customPatterns' });
  const [sample, setSample] = useState(() => t('sampleDefault'));
  const [preview, setPreview] = useState<DlpTestResultDTO | null>(null);
  // A newer policy from the server (saved here or elsewhere) becomes the new baseline.
  useEffect(() => { form.reset(fromDTO(policy)); }, [policy, form]);
  const values = form.watch();
  // Changed when the saved policy differs, or a pattern row is half filled in (saving then shows what is missing).
  const dirty = JSON.stringify(toInput(values)) !== JSON.stringify(toInput(fromDTO(policy)))
    || values.customPatterns.some((p) => !p.name.trim() !== !p.pattern);
  const detectorLabel = (d: DlpDetector) => t(`detectorLabels.${d}`);

  const save = useMutation({
    mutationFn: (f: PolicyForm) => api.put<DlpPolicyDTO>('/security/dlp', toInput(f)),
    onSuccess: (d) => { qc.setQueryData(['security', 'dlp'], d); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success(t('saved')); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const test = useMutation({
    mutationFn: (f: PolicyForm) => api.post<DlpTestResultDTO>('/security/dlp/test', { text: sample, policy: { ...toInput(f), mode: f.mode === 'off' ? 'warn' : f.mode } }),
    onSuccess: setPreview, onError: (e) => toast.error(errorMessage(e)),
  });

  const setOpts = { shouldDirty: true, shouldValidate: form.formState.isSubmitted } as const;
  const toggleDetector = (d: DlpDetector, on: boolean) =>
    form.setValue('detectors', on ? [...new Set([...values.detectors, d])] : values.detectors.filter((x) => x !== d), setOpts);
  const rowError = (i: number, k: 'name' | 'pattern') => translateMessage(form.formState.errors.customPatterns?.[i]?.[k]?.message, tv);

  return (
    <SettingsSection
        title={t('title')}
        description={t('description')}
        actions={values.mode === 'off' ? <Badge>{t('modes.off.label')}</Badge> : <Badge variant="dot" tone="positive">{t(`modes.${values.mode}.label`)}</Badge>}>
      <Form form={form} className="flex flex-col gap-4" onSubmit={(v) => save.mutate(v)}>
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-semibold">{t('mode')}</h3>
          <div role="radiogroup" aria-label={t('modeAria')} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {DLP_MODES.map((m) => (
              <button
                key={m} type="button" role="radio" aria-checked={values.mode === m} onClick={() => form.setValue('mode', m, setOpts)}
                className={`rounded-lg border p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${values.mode === m ? 'border-accent bg-accent-soft' : 'border-border hover:bg-surface-2'}`}
              >
                <div className="text-sm font-medium">{t(`modes.${m}.label`)}</div>
                <div className="mt-0.5 text-xs text-fg-muted">{t(`modes.${m}.text`)}</div>
              </button>
            ))}
          </div>
        </Card>

        <Card className="p-4">
          <h3 className="mb-3 text-sm font-semibold">{t('detectors')}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {DLP_DETECTORS.map((d) => (
              <label key={d} className="flex items-center gap-2 text-ui">
                <Checkbox checked={values.detectors.includes(d)} onCheckedChange={(v) => toggleDetector(d, v === true)} aria-label={detectorLabel(d)} />
                {detectorLabel(d)}
              </label>
            ))}
          </div>
          <h4 className="mb-2 mt-4 text-xs font-medium text-fg-muted">{t('customPatterns')}</h4>
          <div className="flex flex-col gap-2">
            {patterns.fields.map((row, i) => {
              const nameErr = rowError(i, 'name');
              const patternErr = rowError(i, 'pattern');
              return (
                <div key={row.id} className="flex flex-col gap-1">
                  <div className="flex flex-wrap gap-2">
                    <Input aria-label={t('patternName')} aria-invalid={nameErr ? true : undefined} maxLength={40} placeholder={t('patternNamePlaceholder')} className="w-40" {...form.register(`customPatterns.${i}.name`)} />
                    <Input aria-label={t('pattern')} aria-invalid={patternErr ? true : undefined} maxLength={300} placeholder="MAT-\d{6}" className="min-w-[180px] flex-1 font-mono text-xs" {...form.register(`customPatterns.${i}.pattern`)} />
                    <Button type="button" variant="ghost" size="icon" aria-label={t('removePattern')} onClick={() => patterns.remove(i)}><Trash2 className="h-4 w-4" /></Button>
                  </div>
                  {(nameErr || patternErr) && <p role="alert" className="text-xs text-negative">{nameErr ?? patternErr}</p>}
                </div>
              );
            })}
            <div><Button type="button" variant="secondary" size="sm" onClick={() => patterns.append({ name: '', pattern: '' })} disabled={patterns.fields.length >= 20}><Plus className="h-3.5 w-3.5" /> {t('addPattern')}</Button></div>
          </div>
        </Card>

        <Card className="grid gap-4 p-4 lg:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-semibold">{t('appliesTo')}</h3>
            {(['prompts', 'sources', 'uploads', 'exports'] as const).map((k) => (
              <div key={k} className="flex items-start justify-between gap-4">
                <div><label htmlFor={`dlp-${k}`} className="text-ui font-medium">{t(`scope.${k}.title`)}</label><p className="mt-0.5 text-xs text-fg-muted">{t(`scope.${k}.text`)}</p></div>
                <Switch id={`dlp-${k}`} checked={!!values.scope[k]} onCheckedChange={(v) => form.setValue(`scope.${k}`, v, setOpts)} />
              </div>
            ))}
          </div>
          <FormField form={form} name="allowText" label={t('allowList')} hint={t('allowListHint')}>
            {(f) => <Textarea rows={6} className="font-mono text-xs" {...f} />}
          </FormField>
        </Card>

        <FormRootError form={form} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={!dirty} onClick={() => form.reset(fromDTO(policy))}>{t('discard')}</Button>
          <SubmitButton form={form} disabled={!dirty} loading={save.isPending}>{t('savePolicy')}</SubmitButton>
        </div>
      </Form>

      <Card className="p-4">
        <h3 className="mb-2 text-sm font-semibold">{t('tryIt')}</h3>
        <Textarea aria-label={t('sampleText')} rows={3} value={sample} onChange={(e) => setSample(e.target.value)} />
        <div className="mt-2 flex justify-end"><Button variant="secondary" size="sm" onClick={() => test.mutate(form.getValues())} loading={test.isPending} disabled={!sample.trim()}><FlaskConical className="h-3.5 w-3.5" /> {t('preview')}</Button></div>
        {preview && (
          <div className="mt-3 rounded-md border border-border bg-surface-2 p-3 text-ui" role="status">
            <div className="mb-1 text-xs text-fg-muted">
              {preview.total === 0 ? t('noneFound') : `${t('matches', { count: preview.total })}: ${Object.entries(preview.counts).map(([k, v]) => `${v} ${(DLP_DETECTORS as readonly string[]).includes(k) ? detectorLabel(k as DlpDetector) : k.replace(/^custom:/, '')}`).join(', ')} — ${preview.outcome === 'block' ? t('wouldBlock') : preview.outcome === 'warn' ? t('allowedRecorded') : t('modelWouldSee')}`}
            </div>
            <p className="whitespace-pre-wrap break-words font-mono text-xs">{preview.redacted}</p>
          </div>
        )}
      </Card>
    </SettingsSection>
  );
}

'use client';
// Phase 5 — data-loss prevention: mode, detectors, custom patterns, scope, allow list and a live preview.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { FlaskConical, Plus, Trash2 } from 'lucide-react';
import {
  DLP_DETECTORS, DLP_DETECTOR_LABELS, DLP_MODES,
  type DlpDetector, type DlpMode, type DlpPolicyDTO, type DlpTestResultDTO, type UpdateDlpPolicyInput,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, EmptyState, Field, Input, Skeleton, Switch, Textarea } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';

type Form = UpdateDlpPolicyInput & { allowText: string };
const fromDTO = (p: DlpPolicyDTO): Form => ({ mode: p.mode, detectors: p.detectors, customPatterns: p.customPatterns, scope: p.scope, allowList: p.allowList, allowText: p.allowList.join('\n') });
const toInput = (f: Form): UpdateDlpPolicyInput => ({
  mode: f.mode, detectors: f.detectors, customPatterns: f.customPatterns.filter((p) => p.name.trim() && p.pattern),
  scope: f.scope, allowList: f.allowText.split(/\n+/).map((s) => s.trim()).filter(Boolean),
});

export function DlpPanel() {
  const t = useTranslations('securityL.dlp');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'dlp'], queryFn: () => api.get<DlpPolicyDTO>('/security/dlp') });
  const [form, setForm] = useState<Form | null>(null);
  const [sample, setSample] = useState('Please email jane.doe@client.example (tel +44 20 7946 0958) about card 4111 1111 1111 1111.');
  const [preview, setPreview] = useState<DlpTestResultDTO | null>(null);
  useEffect(() => { if (q.data) setForm(fromDTO(q.data)); }, [q.data]);
  const dirty = useMemo(() => !!form && !!q.data && JSON.stringify(toInput(form)) !== JSON.stringify(toInput(fromDTO(q.data))), [form, q.data]);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const save = useMutation({
    mutationFn: (f: Form) => api.put<DlpPolicyDTO>('/security/dlp', toInput(f)),
    onSuccess: (d) => { qc.setQueryData(['security', 'dlp'], d); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success(t('saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: (f: Form) => api.post<DlpTestResultDTO>('/security/dlp/test', { text: sample, policy: { ...toInput(f), mode: f.mode === 'off' ? 'warn' : f.mode } }),
    onSuccess: setPreview, onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading || (!form && !q.isError)) return <Skeleton className="h-96 rounded-lg" />;
  if (q.isError || !form) return <EmptyState title={t('loadError')} description={errorMessage(q.error)} action={<Button variant="outline" onClick={() => q.refetch()}>{t('retry')}</Button>} />;
  const toggleDetector = (d: DlpDetector, on: boolean) => set('detectors', on ? [...new Set([...form.detectors, d])] : form.detectors.filter((x) => x !== d));

  return (
    <section>
      <SectionHeading
        title={t('title')}
        description={t('description')}
        actions={form.mode === 'off' ? <Badge>{t('modes.off.label')}</Badge> : <Badge tone="positive">{t(`modes.${form.mode}.label`)}</Badge>}
      />
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(form); }}>
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-medium">{t('mode')}</h3>
          <div role="radiogroup" aria-label={t('modeAria')} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {DLP_MODES.map((m) => (
              <button
                key={m} type="button" role="radio" aria-checked={form.mode === m} onClick={() => set('mode', m)}
                className={`rounded-lg border p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${form.mode === m ? 'border-accent bg-accent-soft' : 'border-border hover:bg-surface-2'}`}
              >
                <div className="text-sm font-medium">{t(`modes.${m}.label`)}</div>
                <div className="mt-0.5 text-xs text-fg-muted">{t(`modes.${m}.text`)}</div>
              </button>
            ))}
          </div>
        </Card>

        <Card className="p-4">
          <h3 className="mb-3 text-sm font-medium">{t('detectors')}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {DLP_DETECTORS.map((d) => (
              <label key={d} className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={form.detectors.includes(d)} onCheckedChange={(v) => toggleDetector(d, v === true)} aria-label={DLP_DETECTOR_LABELS[d]} />
                {DLP_DETECTOR_LABELS[d]}
              </label>
            ))}
          </div>
          <h4 className="mb-2 mt-4 text-xs font-medium text-fg-muted">{t('customPatterns')}</h4>
          <div className="flex flex-col gap-2">
            {form.customPatterns.map((p, i) => (
              <div key={i} className="flex flex-wrap gap-2">
                <Input aria-label={t('patternName')} value={p.name} onChange={(e) => set('customPatterns', form.customPatterns.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder={t('patternNamePlaceholder')} className="h-9 w-40" />
                <Input aria-label={t('pattern')} value={p.pattern} onChange={(e) => set('customPatterns', form.customPatterns.map((x, j) => (j === i ? { ...x, pattern: e.target.value } : x)))} placeholder="MAT-\d{6}" className="h-9 min-w-[180px] flex-1 font-mono text-xs" />
                <Button type="button" variant="ghost" size="icon" aria-label={t('removePattern')} onClick={() => set('customPatterns', form.customPatterns.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
              </div>
            ))}
            <div><Button type="button" variant="outline" size="sm" onClick={() => set('customPatterns', [...form.customPatterns, { name: '', pattern: '' }])} disabled={form.customPatterns.length >= 20}><Plus className="h-3.5 w-3.5" /> {t('addPattern')}</Button></div>
          </div>
        </Card>

        <Card className="grid gap-4 p-4 lg:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-medium">{t('appliesTo')}</h3>
            {(['prompts', 'sources', 'uploads', 'exports'] as const).map((k) => (

              <div key={k} className="flex items-start justify-between gap-4">
                <div><label htmlFor={`dlp-${k}`} className="text-[13px] font-medium">{t(`scope.${k}.title`)}</label><p className="mt-0.5 text-xs text-fg-muted">{t(`scope.${k}.text`)}</p></div>
                <Switch id={`dlp-${k}`} checked={!!form.scope[k]} onCheckedChange={(v) => set('scope', { ...form.scope, [k]: v })} />
              </div>
            ))}
          </div>
          <Field label={t('allowList')} htmlFor="dlp-allow" hint={t('allowListHint')}>
            <Textarea id="dlp-allow" rows={6} value={form.allowText} onChange={(e) => set('allowText', e.target.value)} className="font-mono text-xs" />
          </Field>
        </Card>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={!dirty} onClick={() => q.data && setForm(fromDTO(q.data))}>{t('discard')}</Button>
          <Button type="submit" disabled={!dirty} loading={save.isPending}>{t('savePolicy')}</Button>
        </div>
      </form>

      <Card className="mt-4 p-4">
        <h3 className="mb-2 text-sm font-medium">{t('tryIt')}</h3>
        <Textarea aria-label={t('sampleText')} rows={3} value={sample} onChange={(e) => setSample(e.target.value)} />
        <div className="mt-2 flex justify-end"><Button variant="secondary" size="sm" onClick={() => test.mutate(form)} loading={test.isPending} disabled={!sample.trim()}><FlaskConical className="h-3.5 w-3.5" /> {t('preview')}</Button></div>
        {preview && (
          <div className="mt-3 rounded-md border border-border bg-surface-2 p-3 text-[13px]" role="status">
            <div className="mb-1 text-xs text-fg-muted">
              {preview.total === 0 ? t('noneFound') : `${t('matches', { count: preview.total })}: ${Object.entries(preview.counts).map(([k, v]) => `${v} ${k.replace(/^custom:/, '')}`).join(', ')} — ${preview.outcome === 'block' ? t('wouldBlock') : preview.outcome === 'warn' ? t('allowedRecorded') : t('modelWouldSee')}`}
            </div>
            <p className="whitespace-pre-wrap break-words font-mono text-xs">{preview.redacted}</p>
          </div>
        )}
      </Card>
    </section>
  );
}

'use client';
// Phase 5 — data-loss prevention: mode, detectors, custom patterns, scope, allow list and a live preview.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FlaskConical, Plus, Trash2 } from 'lucide-react';
import {
  DLP_DETECTORS, DLP_DETECTOR_LABELS, DLP_MODES,
  type DlpDetector, type DlpMode, type DlpPolicyDTO, type DlpTestResultDTO, type UpdateDlpPolicyInput,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, EmptyState, Field, Input, Skeleton, Switch, Textarea } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';

const MODE_INFO: Record<DlpMode, { label: string; text: string }> = {
  off: { label: 'Off', text: 'No scanning.' },
  warn: { label: 'Warn', text: 'Calls go through unchanged; each hit is recorded (counts only).' },
  redact: { label: 'Redact', text: 'Sensitive values in prompts are replaced with stable tokens such as [EMAIL_1] before they reach the model.' },
  block: { label: 'Block', text: 'Prompts containing sensitive values are refused. Document passages sent to the model are redacted.' },
};

type Form = UpdateDlpPolicyInput & { allowText: string };
const fromDTO = (p: DlpPolicyDTO): Form => ({ mode: p.mode, detectors: p.detectors, customPatterns: p.customPatterns, scope: p.scope, allowList: p.allowList, allowText: p.allowList.join('\n') });
const toInput = (f: Form): UpdateDlpPolicyInput => ({
  mode: f.mode, detectors: f.detectors, customPatterns: f.customPatterns.filter((p) => p.name.trim() && p.pattern),
  scope: f.scope, allowList: f.allowText.split(/\n+/).map((s) => s.trim()).filter(Boolean),
});

export function DlpPanel() {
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
    onSuccess: (d) => { qc.setQueryData(['security', 'dlp'], d); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success('DLP policy saved'); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: (f: Form) => api.post<DlpTestResultDTO>('/security/dlp/test', { text: sample, policy: { ...toInput(f), mode: f.mode === 'off' ? 'warn' : f.mode } }),
    onSuccess: setPreview, onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading || (!form && !q.isError)) return <Skeleton className="h-96 rounded-lg" />;
  if (q.isError || !form) return <EmptyState title="DLP policy could not be loaded" description={errorMessage(q.error)} action={<Button variant="outline" onClick={() => q.refetch()}>Retry</Button>} />;
  const toggleDetector = (d: DlpDetector, on: boolean) => set('detectors', on ? [...new Set([...form.detectors, d])] : form.detectors.filter((x) => x !== d));

  return (
    <section>
      <SectionHeading
        title="Data-loss prevention"
        description="Deterministic detectors (patterns, checksums and context words) run before every AI call. Matched values are never logged; audit events record counts per detector."
        actions={form.mode === 'off' ? <Badge>Off</Badge> : <Badge tone="positive">{MODE_INFO[form.mode].label}</Badge>}
      />
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); save.mutate(form); }}>
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-medium">Mode</h3>
          <div role="radiogroup" aria-label="DLP mode" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {DLP_MODES.map((m) => (
              <button
                key={m} type="button" role="radio" aria-checked={form.mode === m} onClick={() => set('mode', m)}
                className={`rounded-lg border p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${form.mode === m ? 'border-accent bg-accent-soft' : 'border-border hover:bg-surface-2'}`}
              >
                <div className="text-sm font-medium">{MODE_INFO[m].label}</div>
                <div className="mt-0.5 text-xs text-fg-muted">{MODE_INFO[m].text}</div>
              </button>
            ))}
          </div>
        </Card>

        <Card className="p-4">
          <h3 className="mb-3 text-sm font-medium">Detectors</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {DLP_DETECTORS.map((d) => (
              <label key={d} className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={form.detectors.includes(d)} onCheckedChange={(v) => toggleDetector(d, v === true)} aria-label={DLP_DETECTOR_LABELS[d]} />
                {DLP_DETECTOR_LABELS[d]}
              </label>
            ))}
          </div>
          <h4 className="mb-2 mt-4 text-xs font-medium text-fg-muted">Custom patterns (regular expressions)</h4>
          <div className="flex flex-col gap-2">
            {form.customPatterns.map((p, i) => (
              <div key={i} className="flex flex-wrap gap-2">
                <Input aria-label="Pattern name" value={p.name} onChange={(e) => set('customPatterns', form.customPatterns.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder="Matter number" className="h-9 w-40" />
                <Input aria-label="Pattern" value={p.pattern} onChange={(e) => set('customPatterns', form.customPatterns.map((x, j) => (j === i ? { ...x, pattern: e.target.value } : x)))} placeholder="MAT-\d{6}" className="h-9 min-w-[180px] flex-1 font-mono text-xs" />
                <Button type="button" variant="ghost" size="icon" aria-label="Remove pattern" onClick={() => set('customPatterns', form.customPatterns.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
              </div>
            ))}
            <div><Button type="button" variant="outline" size="sm" onClick={() => set('customPatterns', [...form.customPatterns, { name: '', pattern: '' }])} disabled={form.customPatterns.length >= 20}><Plus className="h-3.5 w-3.5" /> Add pattern</Button></div>
          </div>
        </Card>

        <Card className="grid gap-4 p-4 lg:grid-cols-2">
          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-medium">Applies to</h3>
            {([
              ['prompts', 'Prompts and instructions', 'What people type: questions, instructions, drafting requests. Checked before every model call.'],
              ['sources', 'Also redact document passages (stricter)', 'Redacts passages from documents before the model sees them. Citations then quote the redacted text, so quotes containing a token no longer match the document exactly and may not verify. Always on in Block mode.'],
              ['uploads', 'Text uploads', 'Scans text-based uploads (txt, md, csv, html, eml, json, xml). Block mode refuses them; other modes record a hit.'],
              ['exports', 'Exports', 'Redacts exported text (Redact and Block) or records hits (Warn).'],
            ] as const).map(([k, title, text]) => (
              <div key={k} className="flex items-start justify-between gap-4">
                <div><label htmlFor={`dlp-${k}`} className="text-[13px] font-medium">{title}</label><p className="mt-0.5 text-xs text-fg-muted">{text}</p></div>
                <Switch id={`dlp-${k}`} checked={!!form.scope[k]} onCheckedChange={(v) => set('scope', { ...form.scope, [k]: v })} />
              </div>
            ))}
          </div>
          <Field label="Allow list" htmlFor="dlp-allow" hint="One per line: exact values, or @domain for every email address at that domain (e.g. @yourfirm.com).">
            <Textarea id="dlp-allow" rows={6} value={form.allowText} onChange={(e) => set('allowText', e.target.value)} className="font-mono text-xs" />
          </Field>
        </Card>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={!dirty} onClick={() => q.data && setForm(fromDTO(q.data))}>Discard</Button>
          <Button type="submit" disabled={!dirty} loading={save.isPending}>Save policy</Button>
        </div>
      </form>

      <Card className="mt-4 p-4">
        <h3 className="mb-2 text-sm font-medium">Try it</h3>
        <Textarea aria-label="Sample text" rows={3} value={sample} onChange={(e) => setSample(e.target.value)} />
        <div className="mt-2 flex justify-end"><Button variant="secondary" size="sm" onClick={() => test.mutate(form)} loading={test.isPending} disabled={!sample.trim()}><FlaskConical className="h-3.5 w-3.5" /> Preview with these settings</Button></div>
        {preview && (
          <div className="mt-3 rounded-md border border-border bg-surface-2 p-3 text-[13px]" role="status">
            <div className="mb-1 text-xs text-fg-muted">
              {preview.total === 0 ? 'No sensitive data found.' : `${preview.total} match${preview.total === 1 ? '' : 'es'}: ${Object.entries(preview.counts).map(([k, v]) => `${v} ${k.replace(/^custom:/, '')}`).join(', ')} — ${preview.outcome === 'block' ? 'this prompt would be blocked' : preview.outcome === 'warn' ? 'allowed and recorded' : 'the model would see:'}`}
            </div>
            <p className="whitespace-pre-wrap break-words font-mono text-xs">{preview.redacted}</p>
          </div>
        )}
      </Card>
    </section>
  );
}

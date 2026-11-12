'use client';
import { useTranslations } from 'next-intl';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { CustomAgentInputField, IntakeFieldType } from '@edura/shared';
import { Button, Checkbox, Field, Input, Select, Textarea } from '@/components/ui';

/** Same field types as the Intake request-type builder (Settings → Intake). */
export const FIELD_TYPES: Array<{ value: IntakeFieldType; label: string }> = [
  { value: 'text', label: 'Short text' },
  { value: 'textarea', label: 'Long text' },
  { value: 'select', label: 'Choice' },
  { value: 'date', label: 'Date' },
  { value: 'number', label: 'Number' },
  { value: 'checkbox', label: 'Yes / no' },
  { value: 'file', label: 'File (attach in Sources)' },
];

export interface FieldDraft { key: string; label: string; type: IntakeFieldType; required: boolean; options: string; help: string }

export const toDraft = (f: CustomAgentInputField): FieldDraft => ({
  key: f.key, label: f.label, type: f.type, required: f.required, options: (f.options ?? []).join('\n'), help: f.help ?? '',
});

/** A stable key from a label, unique among the other fields. Existing keys never change. */
export function keyFor(label: string, taken: Set<string>): string {
  let base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 36) || 'field';
  if (!/^[a-z]/.test(base)) base = `f_${base}`;
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}_${i}`.slice(0, 40);
  return key;
}

/** Drafts → field definitions (keys assigned from labels for new fields). */
export function fromDrafts(drafts: FieldDraft[], t?: (key: string, values?: Record<string, string>) => string): { fields: CustomAgentInputField[]; error: string | null } {
  const taken = new Set(drafts.map((d) => d.key).filter(Boolean));
  const fields: CustomAgentInputField[] = [];
  for (const d of drafts) {
    const label = d.label.trim();
    if (!label) return { fields: [], error: t ? t('errors.label') : 'Every input field needs a label' };
    let key = d.key;
    if (!key) { key = keyFor(label, taken); taken.add(key); }
    const f: CustomAgentInputField = { key, label, type: d.type, required: d.required };
    if (d.type === 'select') {
      f.options = d.options.split('\n').map((o) => o.trim()).filter(Boolean);
      if (!f.options.length) return { fields: [], error: t ? t('errors.options', { label }) : `Choice field "${label}" needs options` };
    }
    if (d.help.trim()) f.help = d.help.trim();
    fields.push(f);
  }
  return { fields, error: null };
}

/** Input field builder (the Intake settings pattern): label, type, options, help, required, order. */
export function FieldsEditor({ fields, onChange, disabled }: { fields: FieldDraft[]; onChange: (f: FieldDraft[]) => void; disabled?: boolean }) {
  const t = useTranslations('agentBuilder.fields');
  const set = (i: number, patch: Partial<FieldDraft>) => onChange(fields.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= fields.length) return;
    const next = [...fields];
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(next);
  };
  return (
    <div className="space-y-3">
      {fields.length === 0 && <p className="text-sm text-fg-muted">{t('none')}</p>}
      <ol className="space-y-3">
        {fields.map((f, i) => (
          <li key={i} className="rounded-lg border border-border p-3">
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_180px]">
              <Field label={t('labelN', { n: i + 1 })} htmlFor={`ab-field-label-${i}`}>
                <Input id={`ab-field-label-${i}`} value={f.label} disabled={disabled} maxLength={120} onChange={(e) => set(i, { label: e.target.value })} />
              </Field>
              <Field label={t('type')} htmlFor={`ab-field-type-${i}`}>
                <Select className="w-full" id={`ab-field-type-${i}`} value={f.type} disabled={disabled} onChange={(e) => set(i, { type: e.target.value as IntakeFieldType })}>
                  {FIELD_TYPES.map((ft) => <option key={ft.value} value={ft.value}>{t('types.' + ft.value)}</option>)}
                </Select>
              </Field>
            </div>
            {f.type === 'select' && (
              <Field label={t('options')} htmlFor={`ab-field-opts-${i}`} className="mt-3">
                <Textarea id={`ab-field-opts-${i}`} rows={3} value={f.options} disabled={disabled} onChange={(e) => set(i, { options: e.target.value })} />
              </Field>
            )}
            <Field label={t('helpText')} htmlFor={`ab-field-help-${i}`} className="mt-3">
              <Input id={`ab-field-help-${i}`} value={f.help} disabled={disabled} maxLength={300} onChange={(e) => set(i, { help: e.target.value })} placeholder={t('helpPlaceholder')} />
            </Field>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={f.required} disabled={disabled || f.type === 'file'} onCheckedChange={(v) => set(i, { required: v === true })} aria-label={t('isRequired', { name: f.label || t('field') })} />
                {t('required')} {f.key && <code className="text-xs text-fg-subtle">{f.key}</code>}
              </label>
              {!disabled && (
                <div className="flex gap-1">
                  <Button type="button" size="icon" variant="ghost" aria-label={t('moveUp')} onClick={() => move(i, -1)}><ArrowUp className="h-3.5 w-3.5" aria-hidden /></Button>
                  <Button type="button" size="icon" variant="ghost" aria-label={t('moveDown')} onClick={() => move(i, 1)}><ArrowDown className="h-3.5 w-3.5" aria-hidden /></Button>
                  <Button type="button" size="icon" variant="ghost" aria-label={t('remove')} onClick={() => onChange(fields.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" aria-hidden /></Button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>
      {!disabled && (
        <Button type="button" size="sm" variant="secondary" onClick={() => onChange([...fields, { key: '', label: '', type: 'text', required: false, options: '', help: '' }])}>
          <Plus className="h-3.5 w-3.5" aria-hidden />{t('addInput')}
        </Button>
      )}
    </div>
  );
}

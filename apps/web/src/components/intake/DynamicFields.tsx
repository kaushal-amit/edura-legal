'use client';
import { useTranslations } from 'next-intl';
import type { IntakeFieldDTO } from '@edura/shared';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui';

/** Answers as the form holds them. Numbers are sent as strings; the server parses them. */
export type IntakeAnswerState = Record<string, string | boolean>;

/** Renders a request type's fields. Required markers are guidance: triage asks for anything still missing. */
export function DynamicFields({
  fields, values, onChange, idPrefix,
}: {
  fields: IntakeFieldDTO[];
  values: IntakeAnswerState;
  onChange: (key: string, value: string | boolean) => void;
  idPrefix: string;
}) {
  const t = useTranslations('intake.fields');
  if (!fields.length) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {fields.map((f) => {
        const id = `${idPrefix}-${f.key}`;
        const label = `${f.label}${f.required ? ' *' : ''}`;
        const raw = values[f.key];
        const str = typeof raw === 'string' ? raw : '';
        switch (f.type) {
          case 'textarea':
            return (
              <Field key={f.key} label={label} htmlFor={id} hint={f.help} className="sm:col-span-2">
                <Textarea id={id} value={str} onChange={(e) => onChange(f.key, e.target.value)} rows={4} maxLength={5000} />
              </Field>
            );
          case 'select':
            return (
              <Field key={f.key} label={label} htmlFor={id} hint={f.help}>
                <Select id={id} value={str} onChange={(e) => onChange(f.key, e.target.value)}>
                  <option value="">{t('choose')}</option>
                  {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
                </Select>
              </Field>
            );
          case 'date':
            return (
              <Field key={f.key} label={label} htmlFor={id} hint={f.help}>
                <Input id={id} type="date" value={str} onChange={(e) => onChange(f.key, e.target.value)} />
              </Field>
            );
          case 'number':
            return (
              <Field key={f.key} label={label} htmlFor={id} hint={f.help}>
                <Input id={id} inputMode="decimal" value={str} onChange={(e) => onChange(f.key, e.target.value)} />
              </Field>
            );
          case 'checkbox':
            return (
              <div key={f.key} className="flex items-start gap-2.5 sm:col-span-2">
                <Checkbox id={id} checked={raw === true} onCheckedChange={(v) => onChange(f.key, v === true)} className="mt-0.5" />
                <div>
                  <label htmlFor={id} className="text-sm">{label}</label>
                  {f.help && <p className="text-xs text-fg-subtle">{f.help}</p>}
                </div>
              </div>
            );
          case 'file':
            return (
              <p key={f.key} className="text-xs text-fg-muted sm:col-span-2">
                {t('attachBelow', { label, help: f.help ? ` (${f.help})` : '' })}
              </p>
            );
          default:
            return (
              <Field key={f.key} label={label} htmlFor={id} hint={f.help}>
                <Input id={id} value={str} onChange={(e) => onChange(f.key, e.target.value)} maxLength={5000} />
              </Field>
            );
        }
      })}
    </div>
  );
}

/** Starting answers for a type: booleans for checkboxes, empty strings otherwise. */
export function emptyAnswers(fields: IntakeFieldDTO[]): IntakeAnswerState {
  const out: IntakeAnswerState = {};
  for (const f of fields) if (f.type !== 'file') out[f.key] = f.type === 'checkbox' ? false : '';
  return out;
}

/** The answers as the API expects them: blank values dropped. */
export function answersPayload(fields: IntakeFieldDTO[], values: IntakeAnswerState): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const f of fields) {
    if (f.type === 'file') continue;
    const v = values[f.key];
    if (typeof v === 'boolean') out[f.key] = v;
    else if (typeof v === 'string' && v.trim() !== '') out[f.key] = v.trim();
  }
  return out;
}

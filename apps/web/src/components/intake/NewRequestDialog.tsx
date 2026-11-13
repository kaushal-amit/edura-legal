'use client';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Paperclip, X } from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import type { IntakeSubmitResultDTO, IntakeTypeDTO } from '@edura/shared';
import { INTAKE_MAX_FILES_CLIENT, INTAKE_MAX_FILE_BYTES_CLIENT } from './limits';
import { Button, Dialog, DialogContent, Input, Select, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { DynamicFields, answersPayload, emptyAnswers, type IntakeAnswerState } from './DynamicFields';

// Same limits as the API; the dynamic answers and the attachments are kept beside the form.
const schema = z.object({
  typeId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(10000),
  neededBy: z.string(), // Phase 13 — L1: optional "Needed by" date (yyyy-mm-dd)
});

export function NewRequestDialog({
  open, onOpenChange, types, defaultTypeId,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  types: IntakeTypeDTO[];
  defaultTypeId?: string;
}) {
  const t = useTranslations('intake.newDialog');
  const router = useRouter();
  const qc = useQueryClient();
  const active = useMemo(() => types.filter((t) => t.active), [types]);
  const form = useZodForm(schema, { defaultValues: { typeId: defaultTypeId ?? '', title: '', description: '', neededBy: '' } });
  const tp = useTranslations('intake.p13');
  const typeId = form.watch('typeId');
  const [answers, setAnswers] = useState<IntakeAnswerState>({});
  const [files, setFiles] = useState<File[]>([]);

  const type = active.find((t) => t.id === typeId) ?? null;
  useEffect(() => {
    // A new type brings its own questions.
    setAnswers(type ? emptyAnswers(type.fields) : {});
  }, [type?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      if (f.size > INTAKE_MAX_FILE_BYTES_CLIENT) { form.setError('root', { message: t('fileTooLarge', { name: f.name }) }); continue; }
      if (next.length >= INTAKE_MAX_FILES_CLIENT) { form.setError('root', { message: t('tooManyFiles', { count: INTAKE_MAX_FILES_CLIENT }) }); break; }
      next.push(f);
    }
    setFiles(next);
  };

  const reset = () => {
    form.reset({ typeId: defaultTypeId ?? '', title: '', description: '', neededBy: '' }); setAnswers({}); setFiles([]);
  };

  const submit = async (v: z.output<typeof schema>) => {
    if (!type) return;
    try {
      const res = await api.upload<IntakeSubmitResultDTO>('/intake/requests', files, {
        typeId: type.id,
        title: v.title,
        description: v.description,
        answers: JSON.stringify(answersPayload(type.fields, answers)),
        ...(v.neededBy ? { neededBy: v.neededBy } : {}),
      });
      toast.success(t('sent', { ref: res.reference }));
      await qc.invalidateQueries({ queryKey: ['intake'] });
      onOpenChange(false);
      reset();
      router.push(`/intake/${res.id}`);
    } catch (e) {
      form.setError('root', { message: e instanceof ApiError ? e.message : t('sendFailed') });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}>
      <DialogContent title={t('title')} description={t('description')} className="max-w-2xl">
        <Form form={form} className="space-y-4" onSubmit={submit}>
          <FormField form={form} name="typeId" label={t('requestType')} required>
            {(f) => (
              <Select {...f}>
                <option value="">{t('chooseTypeOption')}</option>
                {active.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            )}
          </FormField>
          {type?.description && <p className="text-xs text-fg-muted">{type.description}</p>}
          <FormField form={form} name="title" label={t('titleLabel')} required>
            {(f) => <Input maxLength={200} placeholder={t('titlePlaceholder')} {...f} />}
          </FormField>
          <FormField form={form} name="description" label={t('details')} hint={t('detailsHint')}>
            {(f) => <Textarea rows={4} maxLength={10000} {...f} />}
          </FormField>
          <FormField form={form} name="neededBy" label={tp('neededByLabel')} hint={tp('neededByHint')}>
            {(f) => <Input type="date" className="sm:w-48" min={new Date().toISOString().slice(0, 10)} {...f} />}
          </FormField>
          {type && <DynamicFields fields={type.fields} values={answers} onChange={(k, v) => setAnswers((a) => ({ ...a, [k]: v }))} idPrefix="intake-new" />}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-fg-muted">
              <span>{t('attachments')}</span>
              <span>{t('upTo', { count: INTAKE_MAX_FILES_CLIENT })}</span>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border-strong px-3 py-2 text-sm text-fg-muted hover:bg-surface-2 focus-within:ring-2 focus-within:ring-[var(--ring)]">
              <Paperclip className="h-4 w-4" aria-hidden />
              <span>{t('addFiles')}</span>
              <input type="file" multiple className="sr-only" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
            </label>
            {files.length > 0 && (
              <ul className="mt-2 space-y-1">
                {files.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex items-center justify-between gap-2 rounded border border-border px-2.5 py-1.5 text-sm">
                    <span className="truncate">{f.name} <span className="text-fg-subtle">({formatBytes(f.size)})</span></span>
                    <button type="button" aria-label={t('removeFile', { name: f.name })} onClick={() => setFiles(files.filter((_, j) => j !== i))} className="rounded p-1 text-fg-muted hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <SubmitButton form={form}>{t('send')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

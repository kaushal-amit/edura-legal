'use client';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { Paperclip, X } from 'lucide-react';
import { toast } from 'sonner';
import type { IntakeSubmitResultDTO, IntakeTypeDTO } from '@edura/shared';
import { INTAKE_MAX_FILES_CLIENT, INTAKE_MAX_FILE_BYTES_CLIENT } from './limits';
import { Button, Dialog, DialogContent, Field, Input, Select, Textarea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { DynamicFields, answersPayload, emptyAnswers, type IntakeAnswerState } from './DynamicFields';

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
  const [typeId, setTypeId] = useState(defaultTypeId ?? '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [answers, setAnswers] = useState<IntakeAnswerState>({});
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const type = active.find((t) => t.id === typeId) ?? null;

  const pickType = (id: string) => {
    setTypeId(id);
    const t = active.find((x) => x.id === id);
    setAnswers(t ? emptyAnswers(t.fields) : {});
  };

  const addFiles = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) {
      if (f.size > INTAKE_MAX_FILE_BYTES_CLIENT) { setError(t('fileTooLarge', { name: f.name })); continue; }
      if (next.length >= INTAKE_MAX_FILES_CLIENT) { setError(t('tooManyFiles', { count: INTAKE_MAX_FILES_CLIENT })); break; }
      next.push(f);
    }
    setFiles(next);
  };

  const reset = () => {
    setTypeId(defaultTypeId ?? ''); setTitle(''); setDescription(''); setAnswers({}); setFiles([]); setError(null);
  };

  const submit = async () => {
    setError(null);
    if (!type) { setError(t('chooseType')); return; }
    if (!title.trim()) { setError(t('addTitle')); return; }
    setBusy(true);
    try {
      const res = await api.upload<IntakeSubmitResultDTO>('/intake/requests', files, {
        typeId: type.id,
        title: title.trim(),
        description: description.trim(),
        answers: JSON.stringify(answersPayload(type.fields, answers)),
      });
      toast.success(t('sent', { ref: res.reference }));
      await qc.invalidateQueries({ queryKey: ['intake'] });
      onOpenChange(false);
      reset();
      router.push(`/intake/${res.id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('sendFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}>
      <DialogContent title={t('title')} description={t('description')} className="max-w-2xl">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
          <Field label={t('requestType')} htmlFor="intake-new-type">
            <Select id="intake-new-type" value={typeId} onChange={(e) => pickType(e.target.value)} required>
              <option value="">{t('chooseTypeOption')}</option>
              {active.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
          {type?.description && <p className="text-xs text-fg-muted">{type.description}</p>}
          <Field label={t('titleLabel')} htmlFor="intake-new-title">
            <Input id="intake-new-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t('titlePlaceholder')} />
          </Field>
          <Field label={t('details')} htmlFor="intake-new-desc" hint={t('detailsHint')}>
            <Textarea id="intake-new-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={4} maxLength={10000} />
          </Field>
          {type && <DynamicFields fields={type.fields} values={answers} onChange={(k, v) => setAnswers((a) => ({ ...a, [k]: v }))} idPrefix="intake-new" />}
          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-fg-muted">
              <span>{t('attachments')}</span>
              <span>{t('upTo', { count: INTAKE_MAX_FILES_CLIENT })}</span>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-[var(--radius)] border border-dashed border-border-strong px-3 py-2 text-sm text-fg-muted hover:bg-surface-2 focus-within:ring-2 focus-within:ring-[var(--ring)]">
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
          {error && <p role="alert" className="text-sm text-negative">{error}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button type="submit" loading={busy} disabled={!type}>{t('send')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

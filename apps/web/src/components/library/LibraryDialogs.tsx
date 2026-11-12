'use client';
/**
 * Library dialogs (new prompt / example and CSV import). Loaded with next/dynamic and mounted only while open.
 * Both are react-hook-form + zod forms; the limits mirror CreateLibraryItemSchema.
 */
import { useMemo, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { FileUp } from 'lucide-react';
import { z } from 'zod';
import { PRACTICE_AREAS, type LibraryItemDTO } from '@edura/shared';
import { api, ApiError } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { Button, Dialog, DialogContent, DialogFooter, Input, Select, Switch, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { parseAreas } from '@/components/library-p8/LibraryAll';

function parseTags(raw: string): string[] {
  return Array.from(new Set(raw.split(',').map((t) => t.trim()).filter(Boolean)));
}

export function CreatePromptDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const tp8 = useTranslations('libraryP8');
  const tl = useTranslations('libraryL');
  const tc = useTranslations('common');
  const schema = useMemo(() => z.object({
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(20_000),
    kind: z.enum(['prompt', 'example']),
    areas: z.string().max(1000),
    tags: z.string().max(2000).superRefine((raw, ctx) => {
      const tags = parseTags(raw);
      if (tags.length > 20) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tl('tagsMax') });
      else if (tags.some((t) => t.length > 40)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tl('tagLength') });
    }),
    published: z.boolean(),
  }), [tl]);
  const form = useZodForm(schema, { defaultValues: { title: '', body: '', kind: 'prompt', areas: '', tags: '', published: false } });
  const bodyLength = form.watch('body').length;

  const create = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.post<LibraryItemDTO>('/library', {
      title: v.title, body: v.body, tags: parseTags(v.tags), published: v.published, kind: v.kind, practiceAreas: parseAreas(v.areas),
    }),
    onSuccess: () => {
      toast.success(tl('promptSaved'));
      void qc.invalidateQueries({ queryKey: ['library'] });
      void qc.invalidateQueries({ queryKey: ['library-all'] });
      onClose();
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={tl('newPrompt')} description={tl('newPromptDesc')} className="w-[min(620px,calc(100vw-32px))]">
        <Form form={form} onSubmit={(v) => create.mutate(v)} className="flex flex-col gap-4">
          <FormField form={form} name="title" label={tl('fieldTitle')} required>
            {(f) => <Input {...f} autoFocus maxLength={200} placeholder={tl('titlePlaceholder')} />}
          </FormField>
          <FormField form={form} name="body" label={tl('fieldPrompt')} hint={tl('promptCount', { count: bodyLength })} required>
            {(f) => <Textarea {...f} rows={8} maxLength={20_000} placeholder={tl('promptPlaceholder')} />}
          </FormField>
          <FormField form={form} name="kind" label={tp8('itemKind')}>
            {(f) => (
              <Select className="w-full" {...f}>
                <option value="prompt">{tp8('kinds.prompt')}</option>
                <option value="example">{tp8('kinds.example')}</option>
              </Select>
            )}
          </FormField>
          <FormField form={form} name="areas" label={tp8('practiceArea')} hint={tp8('practiceAreasHint')}>
            {(f) => <Input {...f} list="lib-practice-areas" placeholder={PRACTICE_AREAS[1]} />}
          </FormField>
          <datalist id="lib-practice-areas">{PRACTICE_AREAS.map((a) => <option key={a} value={a} />)}</datalist>
          <FormField form={form} name="tags" label={tl('fieldTags')} hint={tl('tagsHint')}>
            {(f) => <Input {...f} placeholder={tl('tagsPlaceholder')} />}
          </FormField>
          <label className="flex items-center justify-between gap-4 rounded-md border border-border px-3 py-2.5">
            <span>
              <span className="block text-ui font-medium">{tl('publishLabel')}</span>
              <span className="block text-xs text-fg-subtle">{tl('publishHint')}</span>
            </span>
            <Switch checked={form.watch('published')} onCheckedChange={(v) => form.setValue('published', v, { shouldDirty: true })} aria-label={tl('publishLabel')} />
          </label>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={create.isPending}>{tl('savePrompt')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

const csvSchema = z.object({
  file: z.custom<File>((v) => typeof File !== 'undefined' && v instanceof File, { message: 'validation.required' }),
});

export function ImportCsvDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const tl = useTranslations('libraryL');
  const tc = useTranslations('common');
  const input = useRef<HTMLInputElement>(null);
  const form = useZodForm(csvSchema, { defaultValues: {} });
  const file = form.watch('file') as File | undefined;

  const upload = useMutation({
    mutationFn: async (v: z.output<typeof csvSchema>) => {
      // This endpoint takes a single multipart field named "file".
      const fd = new FormData();
      fd.append('file', v.file);
      const res = await fetch(api.url('/library/import'), { method: 'POST', credentials: 'include', body: fd });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message = data && typeof data === 'object' && 'message' in data ? String((data as { message: unknown }).message) : res.statusText;
        throw new ApiError(res.status, message || tl('importFailed'), data);
      }
      return data as { imported: number };
    },
    onSuccess: ({ imported }) => {
      toast.success(tl('imported', { count: imported }));
      void qc.invalidateQueries({ queryKey: ['library'] });
      void qc.invalidateQueries({ queryKey: ['library-all'] });
      onClose();
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={tl('importTitle')} description={tl('importDesc')} className="w-[min(520px,calc(100vw-32px))]">
        <Form form={form} onSubmit={(v) => upload.mutate(v)} className="flex flex-col gap-4">
          <div className="rounded-md bg-surface-2 px-3 py-2.5 text-xs leading-relaxed text-fg-muted">
            {tl.rich('importHeader', { c: (chunks) => <code className="rounded bg-surface-3 px-1">{chunks}</code> })}
          </div>
          <FormField form={form} name="file" label={tl('chooseCsv')} className="[&>label]:sr-only" render={({ id, invalid, setValue }) => (
            <>
              <input ref={input} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) setValue(f); }} />
              <button
                id={id}
                type="button"
                aria-invalid={invalid || undefined}
                onClick={() => input.current?.click()}
                className={cn(
                  'flex flex-col items-center gap-1.5 rounded-lg border border-dashed px-4 py-7 text-center transition-colors hover:bg-surface-2',
                  invalid ? 'border-negative' : 'border-border-strong',
                )}
              >
                <FileUp className="h-5 w-5 text-fg-subtle" />
                <span className="text-ui font-medium">{file ? file.name : tl('chooseCsv')}</span>
                <span className="text-xs text-fg-subtle">{file ? tl('fileInfo', { size: (file.size / 1024).toFixed(1) }) : tl('rowsLimit')}</span>
              </button>
            </>
          )} />
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={upload.isPending}>{tl('import')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

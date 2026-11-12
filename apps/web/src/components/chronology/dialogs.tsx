'use client';
import { useMemo } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import {
  CHRONOLOGY_SIGNIFICANCE, type ChronologyFactDTO, type ChronologySignificance, type ChronologySourceDTO,
} from '@edura/shared';
import { Button, Dialog, DialogContent, Input, Select, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';

import { errText, SIGNIFICANCE_META } from './shared';
import { ShareDialogP8 } from '@/components/sharing-p8/SharePanel'; // Phase 8 — P

/** Add a fact by hand, optionally with an exact passage from one of the sources. */
export function AddFactDialog({ chronologyId, open, onOpenChange, onCreated }: {
  chronologyId: string; open: boolean; onOpenChange: (v: boolean) => void; onCreated: (f: ChronologyFactDTO) => void;
}) {
  const t = useTranslations('chronologies.dialogs');
  const tc = useTranslations('common');
  const ts = useTranslations('chronologies.shared');
  // Same limits as the API (CreateChronologyFactSchema).
  const schema = useMemo(() => z.object({
    description: z.string().trim().min(1).max(4000),
    dateIso: z.string().trim().regex(/^(\d{4}(-\d{2}(-\d{2})?)?)?$/, t('dateInvalid')),
    dateText: z.string().trim().max(200),
    significance: z.enum(CHRONOLOGY_SIGNIFICANCE),
    sourceFileId: z.string(),
    quote: z.string().trim().max(4000),
  }), [t]);
  const defaults = { description: '', dateIso: '', dateText: '', significance: 'relevant' as ChronologySignificance, sourceFileId: '', quote: '' };
  const form = useZodForm(schema, { defaultValues: defaults });
  const sourceFileId = form.watch('sourceFileId');
  const sources = useQuery({
    queryKey: ['chronology-sources', chronologyId],
    queryFn: () => api.get<ChronologySourceDTO[]>(`/chronologies/${chronologyId}/sources`),
    enabled: open,
  });
  const create = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.post<ChronologyFactDTO>(`/chronologies/${chronologyId}/facts`, {
      description: v.description, dateIso: v.dateIso || null, ...(v.dateText ? { dateText: v.dateText } : {}), significance: v.significance,
      ...(v.sourceFileId ? { sourceFileId: v.sourceFileId } : {}), ...(v.sourceFileId && v.quote ? { quote: v.quote } : {}),
    }),
    onSuccess: (f) => { onCreated(f); toast.success(t('added')); onOpenChange(false); form.reset(defaults); },
    onError: (e) => form.setError('root', { message: errText(e, t('addError')) }),
  });
  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) form.reset(defaults); }}>
      <DialogContent title={t('title')} description={t('description')}>
        <Form form={form} className="space-y-3" onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)}>
          <FormField form={form} name="description" label={t('fact')} required>{(f) => <Textarea rows={3} maxLength={4000} autoFocus {...f} />}</FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField form={form} name="dateIso" label={t('dateLabel')} hint={t('dateHint')}>{(f) => <Input placeholder="2024-03-12" {...f} />}</FormField>
            <FormField form={form} name="dateText" label={t('dateAsStated')}>{(f) => <Input maxLength={200} placeholder={t('dateAsStatedPlaceholder')} {...f} />}</FormField>
          </div>
          <FormField form={form} name="significance" label={t('significance')}>
            {(f) => (
              <Select {...f}>
                {CHRONOLOGY_SIGNIFICANCE.map((s) => <option key={s} value={s}>{ts(`significance.${SIGNIFICANCE_META[s].key}`)}</option>)}
              </Select>
            )}
          </FormField>
          <FormField form={form} name="sourceFileId" label={t('source')}>
            {(f) => (
              <Select {...f}>
                <option value="">{t('noSource')}</option>
                {(sources.data ?? []).map((s) => <option key={s.fileId} value={s.fileId}>{s.name}</option>)}
              </Select>
            )}
          </FormField>
          {sourceFileId && (
            <FormField form={form} name="quote" label={t('exactPassage')} hint={t('exactPassageHint')}>{(f) => <Textarea rows={2} maxLength={4000} {...f} />}</FormField>
          )}
          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={create.isPending}>{t('addFact')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/** Share a chronology with a person, a group or everyone in the workspace (Phase 8 — P: the shared picker). */
export function ShareChronologyDialog({ chronologyId, open, onOpenChange }: { chronologyId: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  return <ShareDialogP8 resourceType="chronology" resourceId={chronologyId} title="" open={open} onOpenChange={onOpenChange} />;
}

'use client';
import { useEffect, useState } from 'react';
import { useFieldArray } from 'react-hook-form';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { History, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  ORG_CONTEXT_MAX_SECTIONS, ORG_CONTEXT_SECTION_MAX_CHARS, type OrgContextDTO, type OrgContextSectionInput, type OrgContextVersionDTO,
} from '@edura/shared';
import { Badge, Button, Card, Dialog, DialogContent, ErrorState, Input, Skeleton, Switch, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { confirmAsync } from '@/components/common/confirm';

/**
 * Phase 8 - H1 (admin): the organisation context document. Priorities, standard positions, risk appetite and approval
 * thresholds, applied to Assist, playbook review, contract review and the Word and Outlook add-ins. Every change is a version.
 */
const sectionSchema = z.object({ key: z.string(), title: z.string().trim().min(1).max(120), body: z.string().max(ORG_CONTEXT_SECTION_MAX_CHARS) });
const orgSchema = z.object({
  title: z.string().trim().max(160),
  enabled: z.boolean(),
  note: z.string().trim().max(300),
  sections: z.array(sectionSchema).max(ORG_CONTEXT_MAX_SECTIONS),
});
type OrgValues = z.input<typeof orgSchema>;
const orgValues = (d: OrgContextDTO): OrgValues => ({
  title: d.title, enabled: d.enabled, note: '',
  // The first time, start from the template so admins see what to write.
  sections: d.exists ? d.sections : d.template.map((s) => ({ key: s.key, title: s.title, body: '' })),
});

export function OrgContextSection() {
  const t = useTranslations('orgContextP8');
  const doc = useQuery({ queryKey: ['org-context'], queryFn: () => api.get<OrgContextDTO>('/org-context') });
  if (doc.isError) return <ErrorState title={t('title')} description={t('loadError')} onRetry={() => doc.refetch()} />;
  if (!doc.data) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-16 w-full rounded-lg" /><Skeleton className="h-64 w-full rounded-lg" /></div>;
  return <OrgContextForm doc={doc.data} />;
}

function OrgContextForm({ doc }: { doc: OrgContextDTO }) {
  const t = useTranslations('orgContextP8');
  const qc = useQueryClient();
  const form = useZodForm(orgSchema, { defaultValues: orgValues(doc) });
  const fields = useFieldArray({ control: form.control, name: 'sections', keyName: 'rid' });
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => { if (!form.formState.isDirty) form.reset(orgValues(doc)); }, [doc]); // eslint-disable-line react-hooks/exhaustive-deps
  const enabled = form.watch('enabled');
  const hints = new Map(doc.template.map((s) => [s.key, s.hint]));
  const dirty = form.formState.isDirty;

  const save = useMutation({
    mutationFn: (v: z.output<typeof orgSchema>) => api.put<OrgContextDTO>('/org-context', {
      title: v.title || 'Organisation context', sections: v.sections as OrgContextSectionInput[], enabled: v.enabled, note: v.note || undefined,
    }),
    onSuccess: (d) => { qc.setQueryData(['org-context'], d); void qc.invalidateQueries({ queryKey: ['org-context', 'versions'] }); form.reset(orgValues(d)); toast.success(t('saved', { version: d.version })); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const addSection = () => {
    const sections = form.getValues('sections');
    let n = sections.length + 1;
    while (sections.some((s) => s.key === `custom_${n}`)) n++;
    fields.append({ key: `custom_${n}`, title: '', body: '' });
  };

  return (
    <Form form={form} onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)} className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-xl">{t('title')}</h2>
          <p className="mt-1 text-sm text-fg-muted">{t('subtitle')}</p>
        </div>
        {doc.exists && (
          <Button type="button" variant="secondary" size="sm" onClick={() => setHistoryOpen(true)}><History className="h-3.5 w-3.5" />{t('history')}</Button>
        )}
      </div>

      <Card className="flex items-start justify-between gap-4 p-5">
        <div>
          <h3 className="text-sm font-semibold">{t('enabled')}</h3>
          <p className="mt-1 text-xs text-fg-muted">{t('enabledHint')}</p>
        </div>
        <Switch checked={enabled} onCheckedChange={(v) => form.setValue('enabled', v, { shouldDirty: true })} aria-label={t('enabled')} />
      </Card>

      <Card className="space-y-4 p-5">
        <FormField form={form} name="title" label={t('docTitle')}>
          {(f) => <Input maxLength={160} {...f} />}
        </FormField>
        {fields.fields.map((s, i) => {
          const titleErr = form.formState.errors.sections?.[i]?.title?.message;
          return (
            <div key={s.rid} className="space-y-1.5 border-t border-border pt-4 first:border-t-0 first:pt-0">
              <div className="flex items-center gap-2">
                <Input aria-label={t('sectionTitle')} maxLength={120} aria-invalid={titleErr ? true : undefined} className="h-8 flex-1 text-sm font-medium" {...form.register(`sections.${i}.title`)} />
                <Button type="button" variant="ghost" size="icon" aria-label={t('removeSection', { title: s.title || s.key })} onClick={() => fields.remove(i)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
              {titleErr && <p role="alert" className="text-xs text-negative">{titleErr}</p>}
              {hints.get(s.key) && <p className="text-xs text-fg-subtle">{hints.get(s.key)}</p>}
              <Textarea aria-label={s.title || s.key} rows={5} maxLength={ORG_CONTEXT_SECTION_MAX_CHARS} placeholder={t('bodyPlaceholder')} {...form.register(`sections.${i}.body`)} />
              <p className="text-right text-2xs tabular-nums text-fg-subtle">{form.watch(`sections.${i}.body`)?.length ?? 0} / {ORG_CONTEXT_SECTION_MAX_CHARS}</p>
            </div>
          );
        })}
        <Button type="button" variant="ghost" size="sm" onClick={addSection} disabled={fields.fields.length >= ORG_CONTEXT_MAX_SECTIONS}><Plus className="h-3.5 w-3.5" />{t('addSection')}</Button>
      </Card>

      <FormRootError form={form} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <FormField form={form} name="note" label={t('note')} className="min-w-[240px] flex-1" hint={doc.exists ? t('current', { version: doc.version, name: doc.updatedByName ?? '' }) : t('notSaved')}>
          {(f) => <Input maxLength={300} placeholder={t('notePlaceholder')} {...f} />}
        </FormField>
        <SubmitButton form={form} disabled={!dirty}>{t('save')}</SubmitButton>
      </div>
      {historyOpen && <HistoryDialog open onOpenChange={setHistoryOpen} />}
    </Form>
  );
}

function HistoryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('orgContextP8');
  const qc = useQueryClient();
  const versions = useQuery({ queryKey: ['org-context', 'versions'], queryFn: () => api.get<OrgContextVersionDTO[]>('/org-context/versions'), enabled: open });
  const restore = useMutation({
    mutationFn: (v: number) => api.post<OrgContextDTO>(`/org-context/versions/${v}/restore`),
    onSuccess: (d) => { qc.setQueryData(['org-context'], d); void qc.invalidateQueries({ queryKey: ['org-context', 'versions'] }); toast.success(t('restored', { version: d.version })); onOpenChange(false); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('history')} description={t('historyHint')} className="max-w-[640px]">
        {versions.isLoading && <Skeleton className="h-32 w-full" />}
        <ul className="divide-y divide-border rounded-md border border-border">
          {(versions.data ?? []).map((v, i) => (
            <li key={v.version} className="flex items-start gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 text-ui font-medium">
                  {t('version', { version: v.version })}
                  {i === 0 && <Badge tone="accent">{t('latest')}</Badge>}
                </div>
                <p className="text-xs text-fg-muted">{new Date(v.createdAt).toLocaleString()}{v.createdByName ? ` · ${v.createdByName}` : ''}{v.note ? ` · ${v.note}` : ''}</p>
              </div>
              {i > 0 && (
                <Button variant="secondary" size="sm" loading={restore.isPending && restore.variables === v.version}
                  onClick={() => { void confirmAsync(t('restoreConfirm', { version: v.version })).then((ok) => { if (ok) restore.mutate(v.version); }); }}>{t('restore')}</Button>
              )}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

'use client';
// Phase 11 — B3: Settings → Features: the workspace's preview terms (accept once per workspace and version).
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import { toast } from 'sonner';
import { useFormatter, useTranslations } from 'next-intl';
import { z } from 'zod';
import { PREVIEW_TERMS_POINTS, type PreviewTermsDTO } from '@edura/shared';
import { Button, Checkbox, Dialog, DialogContent, Notice, Skeleton } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { FEATURES_QUERY_KEY } from '@/lib/features';
import { errorMessage } from '@/lib/hooks';

export const PREVIEW_TERMS_KEY = ['preview-terms'] as const;

const schema = z.object({ confirm: z.boolean().refine((v) => v, { message: 'validation.confirmRequired' }) });

function TermsDialog({ terms, onDone }: { terms: PreviewTermsDTO; onDone: () => void }) {
  const t = useTranslations('p11.preview');
  const qc = useQueryClient();
  const form = useZodForm(schema, { defaultValues: { confirm: false } });
  const accept = useMutation({
    mutationFn: () => api.post<PreviewTermsDTO>('/preview/terms/accept', { version: terms.version, confirm: true }),
    onSuccess: (data) => {
      qc.setQueryData(PREVIEW_TERMS_KEY, data);
      qc.invalidateQueries({ queryKey: ['admin-features'] });
      qc.invalidateQueries({ queryKey: FEATURES_QUERY_KEY });
      qc.invalidateQueries({ queryKey: ['admin-releases'] });
      toast.success(t('acceptedToast'));
      onDone();
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <DialogContent title={t('dialogTitle')} description={t('dialogIntro', { version: terms.version })} className="w-[min(600px,calc(100vw-32px))]">
      <Form form={form} onSubmit={() => accept.mutateAsync().catch(() => undefined)} className="flex flex-col gap-4">
        <ul className="flex flex-col gap-2 rounded-lg border border-border bg-surface-raised p-4 text-ui leading-relaxed text-fg-muted">
          {PREVIEW_TERMS_POINTS.map((p) => <li key={p} className="flex gap-2"><span aria-hidden className="mt-2 h-1 w-1 shrink-0 rounded-full bg-fg-subtle" />{t(`points.${p}`)}</li>)}
        </ul>
        {terms.previewFeatures.length > 0 && (
          <p className="text-xs text-fg-subtle">{t('coversFeatures', { features: terms.previewFeatures.map((f) => f.label).join(', ') })}</p>
        )}
        <FormField form={form} name="confirm" label={t('confirmLabel')}
          render={({ value, setValue, id, invalid }) => (
            <label htmlFor={id} className="flex cursor-pointer items-start gap-2.5 text-ui text-fg">
              <Checkbox id={id} checked={value === true} aria-invalid={invalid} onCheckedChange={(v) => setValue(v === true)} className="mt-0.5" />
              <span>{t('confirm')}</span>
            </label>
          )} />
        <FormRootError form={form} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onDone}>{t('cancel')}</Button>
          <SubmitButton form={form} loading={accept.isPending}>{t('accept')}</SubmitButton>
        </div>
      </Form>
    </DialogContent>
  );
}

export function PreviewTermsCard() {
  const t = useTranslations('p11.preview');
  const format = useFormatter();
  const terms = useQuery({ queryKey: PREVIEW_TERMS_KEY, queryFn: () => api.get<PreviewTermsDTO>('/preview/terms') });
  const [open, setOpen] = React.useState(false);
  if (terms.isLoading) return <Skeleton className="h-[72px] rounded-lg" />;
  if (!terms.data) return null;
  const a = terms.data.acceptance;
  if (terms.data.accepted && a) {
    return (
      <Notice tone="neutral" icon={<FlaskConical className="h-4 w-4" />} title={t('termsTitle')}>
        {t('termsAccepted', { name: a.acceptedBy?.name ?? t('someone'), date: format.dateTime(new Date(a.acceptedAt), { dateStyle: 'medium' }), version: a.version })}
      </Notice>
    );
  }
  return (
    <>
      <Notice tone="info" icon={<FlaskConical className="h-4 w-4" />} title={t('termsTitle')}
        action={<Button size="sm" variant="secondary" onClick={() => setOpen(true)}>{t('review')}</Button>}>
        {t('termsNotAccepted')}
      </Notice>
      <Dialog open={open} onOpenChange={setOpen}>
        {open && <TermsDialog terms={terms.data} onDone={() => setOpen(false)} />}
      </Dialog>
    </>
  );
}

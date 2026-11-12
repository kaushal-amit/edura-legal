'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type { SpaceDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Input, Switch, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';

// Same limits as the API (CreateSpaceSchema).
const schema = z.object({
  name: z.string().trim().min(1).max(200),
  counterpartyName: z.string().trim().max(200),
  description: z.string().trim().max(4000),
  requireGuestApproval: z.boolean(),
});
const defaults = { name: '', counterpartyName: '', description: '', requireGuestApproval: true };

export function CreateSpaceDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated: (s: SpaceDetailDTO) => void;
}) {
  const t = useTranslations('spaces.create');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(schema, { defaultValues: defaults });
  const create = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.post<SpaceDetailDTO>('/spaces', v),
    onSuccess: (s) => {
      void qc.invalidateQueries({ queryKey: ['spaces'] });
      toast.success(t('created'));
      form.reset(defaults);
      onOpenChange(false);
      onCreated(s);
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) form.reset(defaults); }}>
      <DialogContent title={t('title')} description={t('description')}>
        <Form form={form} className="flex flex-col gap-4" onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)}>
          <FormField form={form} name="name" label={t('name')} required>
            {(f) => <Input autoFocus maxLength={200} placeholder={t('namePlaceholder')} {...f} />}
          </FormField>
          <FormField form={form} name="counterpartyName" label={t('externalParty')} hint={t('externalPartyHint')}>
            {(f) => <Input maxLength={200} placeholder={t('externalPartyPlaceholder')} {...f} />}
          </FormField>
          <FormField form={form} name="description" label={t('descriptionLabel')}>
            {(f) => <Textarea maxLength={4000} placeholder={t('descriptionPlaceholder')} {...f} />}
          </FormField>
          <label className="flex items-start gap-3 rounded-md border border-border p-3">
            <Switch checked={form.watch('requireGuestApproval')} onCheckedChange={(v) => form.setValue('requireGuestApproval', v, { shouldDirty: true })} aria-label={t('requireGuestApproval')} className="mt-0.5" />
            <span className="text-ui">
              <span className="block font-medium">{t('twoSided')}</span>
              <span className="text-fg-muted">{t('twoSidedHint')}</span>
            </span>
          </label>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={create.isPending}>{t('submit')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

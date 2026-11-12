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

// Same limits as the API (UpdateSpaceSchema).
const schema = z.object({
  name: z.string().trim().min(1).max(200),
  counterpartyName: z.string().trim().max(200),
  description: z.string().max(4000),
  requireGuestApproval: z.boolean(),
});

export function EditSpaceDialog({ space, onClose }: { space: SpaceDetailDTO; onClose: () => void }) {
  const ts = useTranslations('spaces');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(schema, {
    defaultValues: { name: space.name, counterpartyName: space.counterpartyName, description: space.description, requireGuestApproval: space.requireGuestApproval },
  });
  const save = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.patch<SpaceDetailDTO>(`/spaces/${space.id}`, v),
    onSuccess: (d) => {
      qc.setQueryData(['space', space.id], d);
      void qc.invalidateQueries({ queryKey: ['space', space.id] });
      void qc.invalidateQueries({ queryKey: ['spaces'] });
      toast.success(ts('detail.updated'));
      onClose();
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={ts('detail.editTitle')}>
        <Form form={form} className="flex flex-col gap-4" onSubmit={(v) => save.mutateAsync(v).catch(() => undefined)}>
          <FormField form={form} name="name" label={ts('create.name')} required>{(f) => <Input maxLength={200} autoFocus {...f} />}</FormField>
          <FormField form={form} name="counterpartyName" label={ts('create.externalParty')}>{(f) => <Input maxLength={200} {...f} />}</FormField>
          <FormField form={form} name="description" label={ts('create.descriptionLabel')}>{(f) => <Textarea maxLength={4000} {...f} />}</FormField>
          <label className="flex items-center gap-3 text-ui">
            <Switch checked={form.watch('requireGuestApproval')} onCheckedChange={(v) => form.setValue('requireGuestApproval', v, { shouldDirty: true })} aria-label={ts('create.requireGuestApproval')} />
            {ts('detail.requireGuestApprovalLong')}
          </label>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{tc('save')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

'use client';
import { useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type { ProjectDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, DialogFooter, Input, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errMsg } from './shared';

/** Same limits as the API's CreateProjectSchema / project update. */
export const projectFormSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000),
});

export function CreateProjectDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated?: (p: ProjectDTO) => void;
}) {
  const t = useTranslations('vault.create');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(projectFormSchema, { defaultValues: { name: '', description: '' } });

  useEffect(() => {
    if (open) form.reset({ name: '', description: '' });
  }, [open, form]);

  const create = useMutation({
    mutationFn: (v: z.output<typeof projectFormSchema>) => api.post<ProjectDTO>('/projects', { name: v.name, description: v.description || undefined }),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      onOpenChange(false);
      onCreated?.(p);
    },
    onError: (e) => form.setError('root', { message: errMsg(e, t('error')) }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')}>
        <Form form={form} onSubmit={(v) => create.mutate(v)} className="space-y-4">
          <FormField form={form} name="name" label={t('name')} required>
            {(f) => <Input autoFocus maxLength={200} placeholder={t('namePlaceholder')} {...f} />}
          </FormField>
          <FormField form={form} name="description" label={t('descriptionLabel')}>
            {(f) => <Textarea maxLength={2000} placeholder={t('descriptionPlaceholder')} {...f} />}
          </FormField>
          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <SubmitButton form={form} loading={create.isPending}>{t('submit')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

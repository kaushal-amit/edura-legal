'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type { GridDetailDTO, WorkflowDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, DialogFooter, Input, Textarea, buttonVariants } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errMsg } from '@/components/vault/shared';

const schema = z.object({ name: z.string().trim().min(1).max(200), description: z.string().trim().max(2000) });

export function PublishWorkflowDialog({ grid, open, onOpenChange }: { grid: GridDetailDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('grid.publish');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const form = useZodForm(schema, { defaultValues: { name: '', description: '' } });
  const [created, setCreated] = useState<WorkflowDTO | null>(null);

  useEffect(() => {
    if (!open) return;
    form.reset({
      name: grid.name,
      description: t('defaultDescription', { count: grid.columns.length, titles: grid.columns.map((c) => c.title).join(', ') }).slice(0, 2000),
    });
    setCreated(null);
  }, [open, grid.name, grid.columns, t, form]);

  const publish = useMutation({
    mutationFn: (v: z.output<typeof schema>) => api.post<WorkflowDTO>(`/grids/${grid.id}/publish-workflow`, v),
    onSuccess: (w) => { qc.invalidateQueries({ queryKey: ['workflows'] }); setCreated(w); },
    onError: (e) => form.setError('root', { message: errMsg(e, t('error')) }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')}>
        {created ? (
          <div className="space-y-4">
            <div role="status" className="rounded-lg border border-positive/20 bg-positive-soft px-3 py-2.5 text-ui text-fg">
              {t('created', { name: created.name })}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('close')}</Button>
              <Link href={`/workflows/${created.id}`} className={buttonVariants()}>{t('openWorkflow')}</Link>
            </DialogFooter>
          </div>
        ) : (
          <Form form={form} onSubmit={(v) => publish.mutate(v)} className="space-y-4">
            <FormField form={form} name="name" label={t('workflowName')} required>
              {(f) => <Input autoFocus maxLength={200} {...f} />}
            </FormField>
            <FormField form={form} name="description" label={t('descriptionLabel')}>
              {(f) => <Textarea maxLength={2000} {...f} />}
            </FormField>
            <FormRootError form={form} />
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
              <SubmitButton form={form} loading={publish.isPending} disabled={grid.columns.length === 0}>{t('publish')}</SubmitButton>
            </DialogFooter>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  );
}

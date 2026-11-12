'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { GridDetailDTO, WorkflowDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Input, Textarea, DialogFooter, buttonVariants } from '@/components/ui';
import { api } from '@/lib/api';
import { Field, errMsg } from '@/components/vault/shared';

export function PublishWorkflowDialog({ grid, open, onOpenChange }: { grid: GridDetailDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('grid.publish');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [created, setCreated] = useState<WorkflowDTO | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(grid.name);
    setDescription(t('defaultDescription', { count: grid.columns.length, titles: grid.columns.map((c) => c.title).join(', ') }).slice(0, 2000));
    setCreated(null);
  }, [open, grid.name, grid.columns, t]);

  const publish = useMutation({
    mutationFn: () => api.post<WorkflowDTO>(`/grids/${grid.id}/publish-workflow`, { name: name.trim(), description: description.trim() }),
    onSuccess: (w) => { qc.invalidateQueries({ queryKey: ['workflows'] }); setCreated(w); },
    onError: (e) => toast.error(errMsg(e, t('error'))),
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
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) publish.mutate(); }}>
            <Field label={t('workflowName')}><Input autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label={t('descriptionLabel')}><Textarea value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} /></Field>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
              <Button type="submit" loading={publish.isPending} disabled={!name.trim() || grid.columns.length === 0}>{t('publish')}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

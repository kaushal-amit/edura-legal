'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { ProjectDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { Field, errMsg } from './shared';

export function CreateProjectDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated?: (p: ProjectDTO) => void;
}) {
  const t = useTranslations('vault.create');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const create = useMutation({
    mutationFn: () => api.post<ProjectDTO>('/projects', { name: name.trim(), description: description.trim() || undefined }),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['projects'] });
      setName('');
      setDescription('');
      onOpenChange(false);
      onCreated?.(p);
    },
    onError: (e) => toast.error(errMsg(e, t('error'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Field label={t('name')}>
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder={t('namePlaceholder')} />
          </Field>
          <Field label={t('descriptionLabel')}>
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} placeholder={t('descriptionPlaceholder')} />
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={create.isPending} disabled={!name.trim()}>{t('submit')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

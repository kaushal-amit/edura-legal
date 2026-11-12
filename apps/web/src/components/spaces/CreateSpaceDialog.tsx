'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { SpaceDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Field, Input, Switch, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';

export function CreateSpaceDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated: (s: SpaceDetailDTO) => void;
}) {
  const t = useTranslations('spaces.create');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [description, setDescription] = useState('');
  const [twoSided, setTwoSided] = useState(true);
  const create = useMutation({
    mutationFn: () => api.post<SpaceDetailDTO>('/spaces', {
      name: name.trim(), counterpartyName: counterparty.trim(), description: description.trim(), requireGuestApproval: twoSided,
    }),
    onSuccess: (s) => {
      qc.invalidateQueries({ queryKey: ['spaces'] });
      toast.success(t('created'));
      setName(''); setCounterparty(''); setDescription(''); setTwoSided(true);
      onOpenChange(false);
      onCreated(s);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
          <Field label={t('name')} htmlFor="space-name">
            <Input id="space-name" autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} />
          </Field>
          <Field label={t('externalParty')} htmlFor="space-cp" hint={t('externalPartyHint')}>
            <Input id="space-cp" value={counterparty} maxLength={200} onChange={(e) => setCounterparty(e.target.value)} placeholder={t('externalPartyPlaceholder')} />
          </Field>
          <Field label={t('descriptionLabel')} htmlFor="space-desc">
            <Textarea id="space-desc" value={description} maxLength={4000} onChange={(e) => setDescription(e.target.value)} placeholder={t('descriptionPlaceholder')} />
          </Field>
          <label className="flex items-start gap-3 rounded-md border border-border p-3">
            <Switch checked={twoSided} onCheckedChange={setTwoSided} aria-label={t('requireGuestApproval')} className="mt-0.5" />
            <span className="text-[13px]">
              <span className="block font-medium">{t('twoSided')}</span>
              <span className="text-fg-muted">{t('twoSidedHint')}</span>
            </span>
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" loading={create.isPending} disabled={!name.trim()}>{t('submit')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

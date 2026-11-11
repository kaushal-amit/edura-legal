'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { SpaceDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Field, Input, Switch, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';

export function CreateSpaceDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated: (s: SpaceDetailDTO) => void;
}) {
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
      toast.success('Space created');
      setName(''); setCounterparty(''); setDescription(''); setTwoSided(true);
      onOpenChange(false);
      onCreated(s);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New space" description="A shared room with a client or co-counsel. Nothing is visible to guests until both sides approve it.">
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
          <Field label="Name" htmlFor="space-name">
            <Input id="space-name" autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="Acme acquisition: data room" />
          </Field>
          <Field label="External party" htmlFor="space-cp" hint="The client or firm you are collaborating with.">
            <Input id="space-cp" value={counterparty} maxLength={200} onChange={(e) => setCounterparty(e.target.value)} placeholder="Acme Corp." />
          </Field>
          <Field label="Description" htmlFor="space-desc">
            <Textarea id="space-desc" value={description} maxLength={4000} onChange={(e) => setDescription(e.target.value)} placeholder="What is shared here and why" />
          </Field>
          <label className="flex items-start gap-3 rounded-md border border-border p-3">
            <Switch checked={twoSided} onCheckedChange={setTwoSided} aria-label="Require guest approval" className="mt-0.5" />
            <span className="text-[13px]">
              <span className="block font-medium">Two-sided approval</span>
              <span className="text-fg-muted">Shared items need a host and a guest approval before they become visible.</span>
            </span>
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={!name.trim()}>Create space</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

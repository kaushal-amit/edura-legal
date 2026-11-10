'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ProjectDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { Field, errMsg } from './shared';

export function CreateProjectDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated?: (p: ProjectDTO) => void;
}) {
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
    onError: (e) => toast.error(errMsg(e, 'Could not create the project')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New project" description="A project keeps a matter's documents together so you can search, review and run workflows across them.">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Field label="Name">
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="e.g. Northwind acquisition: diligence" />
          </Field>
          <Field label="Description (optional)">
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} placeholder="What is this matter about?" />
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={!name.trim()}>Create project</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { GridDetailDTO, WorkflowDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { Field, errMsg } from '@/components/vault/shared';

export function PublishWorkflowDialog({ grid, open, onOpenChange }: { grid: GridDetailDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [created, setCreated] = useState<WorkflowDTO | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(grid.name);
    setDescription(`Review grid with ${grid.columns.length} column${grid.columns.length === 1 ? '' : 's'}: ${grid.columns.map((c) => c.title).join(', ')}.`.slice(0, 2000));
    setCreated(null);
  }, [open, grid.name, grid.columns]);

  const publish = useMutation({
    mutationFn: () => api.post<WorkflowDTO>(`/grids/${grid.id}/publish-workflow`, { name: name.trim(), description: description.trim() }),
    onSuccess: (w) => { qc.invalidateQueries({ queryKey: ['workflows'] }); setCreated(w); },
    onError: (e) => toast.error(errMsg(e, 'Could not publish the workflow')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Publish as workflow" description="Save these columns as a reusable workflow that anyone in the workspace can run on other documents.">
        {created ? (
          <div className="space-y-4">
            <div className="rounded-[var(--radius)] border border-positive/30 bg-positive-soft px-3 py-2.5 text-sm text-positive">
              “{created.name}” is now available in Workflows.
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
              <Link href={`/workflows/${created.id}`}><Button>Open workflow</Button></Link>
            </div>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) publish.mutate(); }}>
            <Field label="Workflow name"><Input autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Description"><Textarea value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} /></Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" loading={publish.isPending} disabled={!name.trim() || grid.columns.length === 0}>Publish</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

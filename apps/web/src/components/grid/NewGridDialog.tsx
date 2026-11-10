'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import type { GridColumnInput, GridDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { FilePicker, useProjectFiles } from '@/components/vault/FilePicker';
import { Field, errMsg } from '@/components/vault/shared';
import { ColumnListEditor, cleanColumn, isColumnValid } from './ColumnEditor';

export function NewGridDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const files = useProjectFiles(open ? projectId : null);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [columns, setColumns] = useState<GridColumnInput[]>([]);
  const seeded = useRef(false);

  // Default selection: every ready file in the project.
  useEffect(() => {
    if (!open) { seeded.current = false; return; }
    if (files.data && !seeded.current) {
      seeded.current = true;
      setFileIds(files.data.filter((f) => f.status === 'ready').map((f) => f.id));
    }
  }, [open, files.data]);

  const suggest = useMutation({
    mutationFn: () => api.post<GridColumnInput[]>('/grids/propose-columns', { projectId, goal: goal.trim() || undefined, fileIds: fileIds.length ? fileIds : undefined }),
    onSuccess: (cols) => {
      if (!cols.length) { toast.info('No suggestions were returned. Add columns manually.'); return; }
      setColumns((prev) => {
        const have = new Set(prev.filter(isColumnValid).map((c) => c.title.trim().toLowerCase()));
        return [...prev.filter(isColumnValid), ...cols.filter((c) => !have.has(c.title.trim().toLowerCase()))];
      });
    },
    onError: (e) => toast.error(errMsg(e, 'Could not suggest columns')),
  });

  const valid = columns.filter(isColumnValid);
  const incomplete = columns.length - valid.length;
  const create = useMutation({
    mutationFn: () =>
      api.post<GridDetailDTO>('/grids', {
        projectId,
        name: name.trim(),
        fileIds,
        columns: valid.length ? valid.map(cleanColumn) : undefined,
      }),
    onSuccess: (g) => {
      qc.invalidateQueries({ queryKey: ['grids', projectId] });
      qc.setQueryData(['grid', g.id], g);
      onOpenChange(false);
      setName(''); setGoal(''); setColumns([]);
      router.push(`/vault/${projectId}/grids/${g.id}`);
    },
    onError: (e) => toast.error(errMsg(e, 'Could not create the review grid')),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="New review grid"
        description="Each document becomes a row and each question a column. Answers are extracted with citations to the source text."
        className="w-[min(760px,calc(100vw-32px))]"
      >
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Grid name">
              <Input autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder="e.g. Change-of-control review" />
            </Field>
            <Field label="What are you reviewing for? (optional)" hint="Used to suggest columns.">
              <Input value={goal} maxLength={2000} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. Assignment and termination risks" />
            </Field>
          </div>

          <div>
            <div className="mb-1 text-xs font-medium text-fg-muted">Documents</div>
            <FilePicker projectId={projectId} selected={fileIds} onChange={setFileIds} maxHeight={180} />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <div>
                <div className="text-xs font-medium text-fg-muted">Columns</div>
                <div className="text-xs text-fg-subtle">
                  {columns.length ? 'Edit the questions before creating the grid.' : 'Leave empty to have columns proposed automatically from the documents.'}
                </div>
              </div>
              <Button type="button" variant="outline" size="sm" loading={suggest.isPending} onClick={() => suggest.mutate()} disabled={!fileIds.length}>
                {!suggest.isPending && <Sparkles className="h-3.5 w-3.5" />}Suggest columns
              </Button>
            </div>
            <ColumnListEditor columns={columns} onChange={setColumns} />
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
            <span className="text-xs text-fg-subtle">
              {fileIds.length} document{fileIds.length === 1 ? '' : 's'} × {valid.length || 'suggested'} column{valid.length === 1 ? '' : 's'}
              {incomplete > 0 && <span className="text-caution"> · {incomplete} incomplete column{incomplete === 1 ? '' : 's'} will be skipped</span>}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button loading={create.isPending} disabled={!name.trim() || !fileIds.length} onClick={() => create.mutate()}>Create grid</Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

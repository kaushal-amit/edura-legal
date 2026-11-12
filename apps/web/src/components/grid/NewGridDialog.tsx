'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { GridColumnInput, GridDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { FilePicker, useProjectFiles } from '@/components/vault/FilePicker';
import { Field, errMsg } from '@/components/vault/shared';
import { ColumnListEditor, cleanColumn, isColumnValid } from './ColumnEditor';

export function NewGridDialog({ projectId, open, onOpenChange }: { projectId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('grid.newGrid');
  const tc = useTranslations('common');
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
      if (!cols.length) { toast.info(t('noSuggestions')); return; }
      setColumns((prev) => {
        const have = new Set(prev.filter(isColumnValid).map((c) => c.title.trim().toLowerCase()));
        return [...prev.filter(isColumnValid), ...cols.filter((c) => !have.has(c.title.trim().toLowerCase()))];
      });
    },
    onError: (e) => toast.error(errMsg(e, t('suggestError'))),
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
    onError: (e) => toast.error(errMsg(e, t('createError'))),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('title')}
        description={t('description')}
        className="w-[min(760px,calc(100vw-32px))]"
      >
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-4">
            <Field label={t('gridName')}>
              <Input autoFocus value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder={t('gridNamePlaceholder')} />
            </Field>
            <Field label={t('goalLabel')} hint={t('goalHint')}>
              <Input value={goal} maxLength={2000} onChange={(e) => setGoal(e.target.value)} placeholder={t('goalPlaceholder')} />
            </Field>
          </div>

          <div>
            <div className="mb-1 text-xs font-medium text-fg-muted">{t('documents')}</div>
            <FilePicker projectId={projectId} selected={fileIds} onChange={setFileIds} maxHeight={180} />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <div>
                <div className="text-xs font-medium text-fg-muted">{t('columns')}</div>
                <div className="text-xs text-fg-subtle">
                  {columns.length ? t('editQuestions') : t('leaveEmpty')}
                </div>
              </div>
              <Button type="button" variant="outline" size="sm" loading={suggest.isPending} onClick={() => suggest.mutate()} disabled={!fileIds.length}>
                {!suggest.isPending && <Sparkles className="h-3.5 w-3.5" />}{t('suggest')}
              </Button>
            </div>
            <ColumnListEditor columns={columns} onChange={setColumns} />
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-border pt-4">
            <span className="text-xs text-fg-subtle">
              {valid.length ? t('summary', { docs: fileIds.length, columns: valid.length }) : t('summarySuggested', { docs: fileIds.length })}
              {incomplete > 0 && <span className="text-caution"> · {t('incomplete', { count: incomplete })}</span>}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
              <Button loading={create.isPending} disabled={!name.trim() || !fileIds.length} onClick={() => create.mutate()}>{t('create')}</Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

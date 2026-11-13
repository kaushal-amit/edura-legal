'use client';
import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import type { GridColumnInput, GridDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Input } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { FilePicker, useProjectFiles } from '@/components/vault/FilePicker';
import { errMsg } from '@/components/vault/shared';
import { ColumnListEditor, cleanColumn, isColumnValid } from './ColumnEditor';

// Mirrors the API's CreateGridSchema limits; incomplete columns are dropped (and counted) rather than blocking.
const schema = z.object({
  name: z.string().trim().min(1).max(200),
  goal: z.string().trim().max(2000),
  fileIds: z.array(z.string()).min(1),
  columns: z.array(z.custom<GridColumnInput>()),
});

export function NewGridDialog({ projectId, open, onOpenChange, initialFileIds }: {
  projectId: string; open: boolean; onOpenChange: (o: boolean) => void;
  /** Phase 14 — F1: preselected files (a next step from an upload or a cited answer); default every ready file. */
  initialFileIds?: string[];
}) {
  const t = useTranslations('grid.newGrid');
  const tc = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const files = useProjectFiles(open ? projectId : null);
  const form = useZodForm(schema, { defaultValues: { name: '', goal: '', fileIds: [], columns: [] } });
  const [goal, fileIds, columns] = form.watch(['goal', 'fileIds', 'columns']);
  const setColumns = (next: GridColumnInput[] | ((prev: GridColumnInput[]) => GridColumnInput[])) =>
    form.setValue('columns', typeof next === 'function' ? next(form.getValues('columns')) : next, { shouldDirty: true });
  const seeded = useRef(false);

  // Default selection: every ready file in the project.
  useEffect(() => {
    if (!open) { seeded.current = false; return; }
    if (files.data && !seeded.current) {
      seeded.current = true;
      const ready = files.data.filter((f) => f.status === 'ready').map((f) => f.id);
      const picked = initialFileIds?.length ? ready.filter((id) => initialFileIds.includes(id)) : [];
      form.reset({ name: '', goal: '', columns: [], fileIds: picked.length ? picked : ready });
    }
  }, [open, files.data, form, initialFileIds]);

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
    mutationFn: (v: z.output<typeof schema>) => {
      const cols = v.columns.filter(isColumnValid);
      return api.post<GridDetailDTO>('/grids', {
        projectId,
        name: v.name,
        fileIds: v.fileIds,
        columns: cols.length ? cols.map(cleanColumn) : undefined,
      });
    },
    onSuccess: (g) => {
      qc.invalidateQueries({ queryKey: ['grids', projectId] });
      qc.setQueryData(['grid', g.id], g);
      onOpenChange(false);
      form.reset();
      router.push(`/vault/${projectId}/grids/${g.id}`);
    },
    onError: (e) => form.setError('root', { message: errMsg(e, t('createError')) }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('title')}
        description={t('description')}
        className="w-[min(760px,calc(100vw-32px))]"
      >
        <Form form={form} onSubmit={(v) => create.mutate(v)} className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField form={form} name="name" label={t('gridName')} required>
              {(f) => <Input autoFocus maxLength={200} placeholder={t('gridNamePlaceholder')} {...f} />}
            </FormField>
            <FormField form={form} name="goal" label={t('goalLabel')} hint={t('goalHint')}>
              {(f) => <Input maxLength={2000} placeholder={t('goalPlaceholder')} {...f} />}
            </FormField>
          </div>

          <FormField
            form={form} name="fileIds" label={t('documents')} required
            render={({ value, setValue }) => <FilePicker projectId={projectId} selected={value} onChange={setValue} maxHeight={180} />}
          />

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

          <FormRootError form={form} />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <span className="text-xs text-fg-subtle">
              {valid.length ? t('summary', { docs: fileIds.length, columns: valid.length }) : t('summarySuggested', { docs: fileIds.length })}
              {incomplete > 0 && <span className="text-caution"> · {t('incomplete', { count: incomplete })}</span>}
            </span>
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
              <SubmitButton form={form} loading={create.isPending}>{t('create')}</SubmitButton>
            </div>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

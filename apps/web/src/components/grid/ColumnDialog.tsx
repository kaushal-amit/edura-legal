'use client';
import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Plus, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { GRID_COLUMN_TYPES, type GridColumnDTO, type GridColumnInput, type GridDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, DialogFooter, Input, Select, Textarea } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { errMsg } from '@/components/vault/shared';
import { cleanColumn, emptyColumn } from './ColumnEditor';
import { ManualColumnHint, SuggestTypeButton } from '@/components/grid-p7/SuggestType';
import { ImproveQuestionButton } from '@/components/grid-p8/ImproveQuestion';
import { ColumnContextFields, type ColumnContextValue } from '@/components/grid-p7/ColumnContext';
import { useGridOverlay } from '@/components/grid-p7/overlay';

/** A "Required" issue that goes through the translated zod error map (a custom message would be shown untranslated). */
const required = (field: string): z.IssueData => ({ code: z.ZodIssueCode.too_small, minimum: 1, type: 'string', inclusive: true, path: [field] });

// Mirrors GridColumnInputSchema: a question is required unless the column is filled in by hand.
const columnSchema = z.object({
  title: z.string().trim().min(1).max(120),
  type: z.enum(GRID_COLUMN_TYPES),
  prompt: z.string().trim().max(4000),
  options: z.string(),
}).superRefine((v, ctx) => {
  if (v.type !== 'manual' && !v.prompt) ctx.addIssue(required('prompt'));
});
type ColumnForm = z.input<typeof columnSchema>;

const toForm = (c: GridColumnInput): ColumnForm => ({ title: c.title, type: c.type, prompt: c.prompt, options: (c.options ?? []).join(', ') });
const fromForm = (v: ColumnForm): GridColumnInput => ({
  title: v.title, prompt: v.prompt, type: v.type,
  options: v.options.split(',').map((o) => o.trim()).filter(Boolean),
});

/** Add a column (with AI suggestions) or edit an existing one. Both return the refreshed grid. */
export function ColumnDialog({ grid, column, open, onOpenChange, onSaved }: {
  grid: GridDetailDTO; column: GridColumnDTO | null; open: boolean; onOpenChange: (o: boolean) => void; onSaved: (g: GridDetailDTO) => void;
}) {
  const t = useTranslations('grid.columnDialog');
  const tc = useTranslations('common');
  const tg = useTranslations('grid');
  const tcol = useTranslations('grid.columns');
  const editing = !!column;
  const form = useZodForm(columnSchema, { defaultValues: toForm(emptyColumn()) });
  const watched = form.watch();
  const value = fromForm(watched);
  /** Applies a whole column definition (suggestion, improved question, suggested type). */
  const setValue = (c: GridColumnInput) => {
    const next = toForm(c);
    (Object.keys(next) as (keyof ColumnForm)[]).forEach((k) => form.setValue(k, next[k], { shouldDirty: true, shouldValidate: form.formState.isSubmitted }));
  };
  const [suggestions, setSuggestions] = useState<GridColumnInput[]>([]);
  // Phase 7 — B: conditional-column dependencies and reference file.
  const p7 = useGridOverlay(grid.id);
  const initialContext = (): ColumnContextValue => {
    const c = column ? p7.overlay?.columns.find((x) => x.columnId === column.id) : undefined;
    return { dependsOn: c?.dependsOn ?? [], referenceFileId: c?.referenceFileId ?? column?.referenceFileId ?? null };
  };
  const [context, setContext] = useState<ColumnContextValue>(initialContext);

  useEffect(() => {
    if (!open) return;
    form.reset(toForm(column ? { title: column.title, prompt: column.prompt, type: column.type, options: column.options ?? undefined } : emptyColumn()));
    setSuggestions([]);
    setContext(initialContext());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, column]);

  /** Saves the context through the column config endpoint when it differs from what is stored. */
  const saveContext = async (g: GridDetailDTO, colId: string | undefined, rerun: boolean) => {
    if (!colId) return;
    const before = column ? initialContext() : { dependsOn: [], referenceFileId: null };
    const same = before.referenceFileId === context.referenceFileId
      && before.dependsOn.length === context.dependsOn.length && before.dependsOn.every((d) => context.dependsOn.includes(d));
    if (same) return;
    try {
      p7.set(await api.patch(`/grids/${g.id}/columns/${colId}/config`, { dependsOn: context.dependsOn, referenceFileId: context.referenceFileId, rerun }));
    } catch (e) {
      toast.error(errMsg(e, t('contextError')));
    }
  };

  const save = useMutation({
    mutationFn: (c: GridColumnInput) =>
      editing
        ? api.patch<GridDetailDTO>(`/grids/${grid.id}/columns/${column!.id}`, cleanColumn(c))
        : api.post<GridDetailDTO>(`/grids/${grid.id}/columns`, cleanColumn(c)),
    onError: (e) => form.setError('root', { message: errMsg(e, editing ? t('updateError') : t('addError')) }),
  });

  const suggest = useMutation({
    mutationFn: () =>
      api.post<GridColumnInput[]>('/grids/propose-columns', {
        projectId: grid.projectId,
        fileIds: grid.rows.slice(0, 50).map((r) => r.fileId),
        goal: value.title.trim() || value.prompt.trim() ? `Columns related to: ${[value.title, value.prompt].filter(Boolean).join('. ')}`.slice(0, 2000) : undefined,
      }),
    onSuccess: (cols) => {
      const have = new Set(grid.columns.map((c) => c.title.trim().toLowerCase()));
      const fresh = cols.filter((c) => !have.has(c.title.trim().toLowerCase()));
      setSuggestions(fresh);
      if (!fresh.length) toast.info(t('noSuggestions'));
    },
    onError: (e) => toast.error(errMsg(e, t('suggestError'))),
  });

  const submit = (v: z.output<typeof columnSchema>) => save.mutate(fromForm(v), {
    onSuccess: async (g) => {
      const colId = column?.id ?? [...g.columns].sort((a, b) => b.ordinal - a.ordinal)[0]?.id;
      const reran = !column || v.prompt !== column.prompt || v.type !== column.type;
      await saveContext(g, colId, !reran || !column);
      onSaved(g);
      onOpenChange(false);
    },
  });
  const addSuggestion = (s: GridColumnInput) =>
    save.mutate(s, {
      onSuccess: (g) => {
        onSaved(g);
        setSuggestions((list) => list.filter((x) => x !== s));
        toast.success(t('added', { title: s.title }));
      },
      onError: (e) => toast.error(errMsg(e, t('addError'))),
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={editing ? t('editTitle') : t('addTitle')}
        description={editing ? t('editDescription') : t('addDescription')}
        className="w-[min(600px,calc(100vw-32px))]"
      >
        <Form form={form} onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_160px]">
            <FormField form={form} name="title" label={tcol('columnTitle')} required>
              {(f) => <Input autoFocus maxLength={120} placeholder={tcol('titlePlaceholder')} {...f} />}
            </FormField>
            <FormField form={form} name="type" label={tcol('answerType')}>
              {(f) => <Select {...f}>{GRID_COLUMN_TYPES.map((k) => <option key={k} value={k}>{tg(`columnType.${k}`)}</option>)}</Select>}
            </FormField>
          </div>
          {value.type === 'manual' ? (
            <ManualColumnHint />
          ) : (
            <>
              <FormField form={form} name="prompt" label={tcol('questionLabel')} required>
                {(f) => <Textarea maxLength={4000} placeholder={tcol('questionPlaceholder')} className="min-h-16" {...f} />}
              </FormField>
              <div className="flex justify-end gap-1">
                <ImproveQuestionButton value={value} onChange={setValue} />
                <SuggestTypeButton value={value} onChange={setValue} />
              </div>
            </>
          )}
          {value.type === 'classification' && (
            <FormField form={form} name="options" label={tcol('allowedValues')} hint={tcol('allowedValuesHint')}>
              {(f) => <Input placeholder={tcol('optionsPlaceholder')} {...f} />}
            </FormField>
          )}
          {value.type !== 'manual' && (
            <ColumnContextFields projectId={grid.projectId} columns={grid.columns} selfId={column?.id ?? null} value={context} onChange={setContext} />
          )}

          {!editing && (
            <div className="rounded-md border border-border bg-surface-2 p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="text-xs text-fg-muted">{t('ideas')}</div>
                <Button type="button" variant="outline" size="sm" loading={suggest.isPending} onClick={() => suggest.mutate()}>
                  {!suggest.isPending && <Sparkles className="h-3.5 w-3.5" />}{t('suggest')}
                </Button>
              </div>
              {suggestions.length > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {suggestions.map((s, i) => (
                    <li key={i} className="flex items-start gap-2 rounded-md border border-border bg-surface px-2.5 py-2">
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setValue({ ...s })} title={t('loadIntoForm')}>
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{s.title}</span>
                          <span className="shrink-0 text-2xs text-fg-subtle">{tg(`columnType.${s.type}`)}</span>
                        </div>
                        <div className="line-clamp-2 text-xs text-fg-muted">{s.prompt}</div>
                      </button>
                      <Button type="button" variant="secondary" size="sm" disabled={save.isPending} onClick={() => addSuggestion(s)}>
                        <Plus className="h-3.5 w-3.5" />{t('add')}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <FormRootError form={form} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{editing ? tc('cancel') : t('done')}</Button>
            <SubmitButton form={form} loading={save.isPending}>{editing ? t('saveAndRerun') : t('addTitle')}</SubmitButton>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

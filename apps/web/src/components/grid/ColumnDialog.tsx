'use client';
import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Plus, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import type { GridColumnDTO, GridColumnInput, GridDetailDTO } from '@edura/shared';
import { Button, Dialog, DialogContent } from '@/components/ui';
import { api } from '@/lib/api';
import { errMsg } from '@/components/vault/shared';
import { COLUMN_TYPE_LABELS, ColumnFields, cleanColumn, emptyColumn, isColumnValid } from './ColumnEditor';
import { ColumnContextFields, type ColumnContextValue } from '@/components/grid-p7/ColumnContext';
import { useGridOverlay } from '@/components/grid-p7/overlay';

/** Add a column (with AI suggestions) or edit an existing one. Both return the refreshed grid. */
export function ColumnDialog({ grid, column, open, onOpenChange, onSaved }: {
  grid: GridDetailDTO; column: GridColumnDTO | null; open: boolean; onOpenChange: (o: boolean) => void; onSaved: (g: GridDetailDTO) => void;
}) {
  const editing = !!column;
  const [value, setValue] = useState<GridColumnInput>(emptyColumn());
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
    setValue(column ? { title: column.title, prompt: column.prompt, type: column.type, options: column.options ?? undefined } : emptyColumn());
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
      toast.error(errMsg(e, 'Could not save the column context'));
    }
  };

  const save = useMutation({
    mutationFn: (c: GridColumnInput) =>
      editing
        ? api.patch<GridDetailDTO>(`/grids/${grid.id}/columns/${column!.id}`, cleanColumn(c))
        : api.post<GridDetailDTO>(`/grids/${grid.id}/columns`, cleanColumn(c)),
    onError: (e) => toast.error(errMsg(e, editing ? 'Could not update the column' : 'Could not add the column')),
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
      if (!fresh.length) toast.info('No new column suggestions for these documents.');
    },
    onError: (e) => toast.error(errMsg(e, 'Could not suggest columns')),
  });

  const submit = () => save.mutate(value, {
    onSuccess: async (g) => {
      const colId = column?.id ?? [...g.columns].sort((a, b) => b.ordinal - a.ordinal)[0]?.id;
      const reran = !column || value.prompt !== column.prompt || value.type !== column.type;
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
        toast.success(`Added "${s.title}"`);
      },
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={editing ? 'Edit column' : 'Add column'}
        description={editing ? 'Saving re-analyses this column for every document.' : 'Ask one question of every document in the grid.'}
        className="w-[min(600px,calc(100vw-32px))]"
      >
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (isColumnValid(value)) submit(); }}>
          <ColumnFields value={value} onChange={setValue} autoFocus />
          {value.type !== 'manual' && (
            <ColumnContextFields projectId={grid.projectId} columns={grid.columns} selfId={column?.id ?? null} value={context} onChange={setContext} />
          )}

          {!editing && (
            <div className="rounded-[var(--radius)] border border-border bg-surface-2 p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="text-xs text-fg-muted">Not sure what to ask? Get column ideas based on these documents.</div>
                <Button type="button" variant="outline" size="sm" loading={suggest.isPending} onClick={() => suggest.mutate()}>
                  {!suggest.isPending && <Sparkles className="h-3.5 w-3.5" />}Suggest columns
                </Button>
              </div>
              {suggestions.length > 0 && (
                <ul className="mt-3 space-y-1.5">
                  {suggestions.map((s, i) => (
                    <li key={i} className="flex items-start gap-2 rounded-[var(--radius)] border border-border bg-surface px-2.5 py-2">
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setValue({ ...s })} title="Load into the form to edit">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{s.title}</span>
                          <span className="shrink-0 rounded bg-surface-3 px-1 py-px text-[10px] text-fg-muted">{COLUMN_TYPE_LABELS[s.type]}</span>
                        </div>
                        <div className="line-clamp-2 text-xs text-fg-muted">{s.prompt}</div>
                      </button>
                      <Button type="button" variant="secondary" size="sm" disabled={save.isPending} onClick={() => addSuggestion(s)}>
                        <Plus className="h-3.5 w-3.5" />Add
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{editing ? 'Cancel' : 'Done'}</Button>
            <Button type="submit" loading={save.isPending} disabled={!isColumnValid(value)}>{editing ? 'Save and rerun' : 'Add column'}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

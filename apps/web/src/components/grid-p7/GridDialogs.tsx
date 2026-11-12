'use client';
// Phase 7 — B3 table instructions, B8 file groups, B10 export options (snippets, background export of large grids).
import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { GRID_INSTRUCTIONS_MAX, type FileDTO, type GridDetailDTO, type GridExportDTO, type GridOverlayDTO, type GridRowDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { Check, Field, Select, errMsg } from '@/components/vault/shared';

export function InstructionsDialog({ gridId, initial, canEdit, open, onOpenChange, onSaved }: {
  gridId: string; initial: string; canEdit: boolean; open: boolean; onOpenChange: (o: boolean) => void; onSaved: (instructions: string) => void;
}) {
  const t = useTranslations('gridP7');
  const [text, setText] = useState(initial);
  useEffect(() => { if (open) setText(initial); }, [open, initial]);
  const save = useMutation({
    mutationFn: () => api.patch<{ instructions: string }>(`/grids/${gridId}/settings`, { instructions: text }),
    onSuccess: (r) => { onSaved(r.instructions); onOpenChange(false); toast.success(t('instructions.saved')); },
    onError: (e) => toast.error(errMsg(e, t('instructions.failed'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('instructions.title')} description={t('instructions.description')} className="w-[min(600px,calc(100vw-32px))]">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Textarea value={text} readOnly={!canEdit} maxLength={GRID_INSTRUCTIONS_MAX} onChange={(e) => setText(e.target.value)}
            placeholder={t('instructions.placeholder')} className="min-h-36" aria-label={t('instructions.title')} />
          <p className="text-xs text-fg-muted">{t('instructions.rerunHint')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
            {canEdit && <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function GroupFilesDialog({ grid, row, overlay, open, onOpenChange, onSaved }: {
  grid: GridDetailDTO; row: GridRowDTO | null; overlay: GridOverlayDTO | undefined; open: boolean;
  onOpenChange: (o: boolean) => void; onSaved: (o: GridOverlayDTO) => void;
}) {
  const t = useTranslations('gridP7');
  // Phase 8 — G: a standalone table (no project) groups the documents that are already its rows.
  const filesQ = useQuery({
    queryKey: ['project-files', grid.projectId ?? `grid:${grid.id}`],
    queryFn: () => (grid.projectId
      ? api.get<FileDTO[]>(`/projects/${grid.projectId}/files`)
      : Promise.resolve(grid.rows.map((r) => ({ id: r.fileId, name: r.fileName, status: 'ready' }) as FileDTO))),
    enabled: open,
  });
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => { if (open) setPicked([]); }, [open]);
  const grouped = row ? overlay?.rows.find((r) => r.rowId === row.id)?.groupFiles ?? [] : [];
  const groupedElsewhere = new Set((overlay?.rows ?? []).flatMap((r) => r.groupFiles.map((g) => g.fileId)));
  const candidates = (filesQ.data ?? []).filter((f) => f.status === 'ready' && f.id !== row?.fileId && !groupedElsewhere.has(f.id));
  const add = useMutation({
    mutationFn: () => api.post<GridOverlayDTO>(`/grids/${grid.id}/rows/${row!.id}/group`, { fileIds: picked }),
    onSuccess: (o) => { onSaved(o); setPicked([]); toast.success(t('group.saved')); },
    onError: (e) => toast.error(errMsg(e, t('group.failed'))),
  });
  const remove = useMutation({
    mutationFn: (fileId: string) => api.del<GridOverlayDTO>(`/grids/${grid.id}/rows/${row!.id}/group/${fileId}`),
    onSuccess: (o) => { if (o) onSaved(o); },
    onError: (e) => toast.error(errMsg(e, t('group.failed'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('group.title')} description={t('group.description', { name: row?.fileName ?? '' })} className="w-[min(560px,calc(100vw-32px))]">
        {grouped.length > 0 && (
          <div className="mb-3">
            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('group.inGroup')}</div>
            <ul className="space-y-1">
              {grouped.map((g) => (
                <li key={g.fileId} className="flex items-center justify-between rounded border border-border px-2 py-1 text-sm">
                  <span className="truncate">{g.fileName}</span>
                  <Button variant="ghost" size="sm" loading={remove.isPending && remove.variables === g.fileId} onClick={() => remove.mutate(g.fileId)}>{t('group.remove')}</Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('group.add')}</div>
        <ul className="max-h-64 space-y-1 overflow-auto">
          {candidates.map((f) => (
            <li key={f.id}>
              <label className="flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-surface-2">
                <Check checked={picked.includes(f.id)} onChange={() => setPicked((p) => (p.includes(f.id) ? p.filter((x) => x !== f.id) : [...p, f.id]))} />
                <span className="truncate">{f.name}</span>
                {grid.rows.some((r) => r.fileId === f.id) && <span className="ml-auto shrink-0 text-[11px] text-fg-subtle">{t('group.ownRow')}</span>}
              </label>
            </li>
          ))}
          {!candidates.length && <li className="text-xs text-fg-subtle">{t('group.none')}</li>}
        </ul>
        <p className="mt-2 text-xs text-fg-muted">{t('group.hint')}</p>
        <div className="mt-3 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('common.close')}</Button>
          <Button disabled={!picked.length} loading={add.isPending} onClick={() => add.mutate()}>{t('group.submit', { n: picked.length })}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ExportDialog({ grid, cellLimit, open, onOpenChange }: {
  grid: GridDetailDTO; cellLimit: number; open: boolean; onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations('gridP7');
  const [format, setFormat] = useState<'csv' | 'xlsx'>('xlsx');
  const [snippets, setSnippets] = useState(false);
  const cells = grid.rows.length * grid.columns.length;
  const background = cells > cellLimit;
  const start = useMutation({
    mutationFn: () => api.post<GridExportDTO>(`/grids/${grid.id}/exports`, { format, snippets }),
    onSuccess: () => { onOpenChange(false); toast.success(t('export.started'), { description: t('export.startedHint') }); },
    onError: (e) => toast.error(errMsg(e, t('export.failed'))),
  });
  const submit = () => {
    if (background) { start.mutate(); return; }
    window.location.href = api.url(`/grids/${grid.id}/export?format=${format}${snippets ? '&snippets=1' : ''}`);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('export.title')} description={t('export.description')} className="w-[min(460px,calc(100vw-32px))]">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Field label={t('export.format')}>
            <Select value={format} onChange={(e) => setFormat(e.target.value as 'csv' | 'xlsx')}>
              <option value="xlsx">Excel (.xlsx)</option>
              <option value="csv">CSV (.csv)</option>
            </Select>
          </Field>
          <label className="flex items-start gap-2 text-sm">
            <Check checked={snippets} onChange={(e) => setSnippets(e.target.checked)} />
            <span>{t('export.snippets')}<span className="block text-xs text-fg-muted">{t('export.snippetsHint')}</span></span>
          </label>
          {background && <p className="rounded bg-surface-2 px-3 py-2 text-xs text-fg-muted">{t('export.background', { n: cells })}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
            <Button type="submit" loading={start.isPending}><Download className="h-3.5 w-3.5" />{background ? t('export.prepare') : t('export.download')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Banner for `?export=<id>` deep links from the "export ready" notification. */
export function ExportReadyBanner({ gridId, exportId, onDismiss }: { gridId: string; exportId: string; onDismiss: () => void }) {
  const t = useTranslations('gridP7');
  const list = useQuery({ queryKey: ['grid-exports', gridId], queryFn: () => api.get<GridExportDTO[]>(`/grids/${gridId}/exports`) });
  const e = list.data?.find((x) => x.id === exportId);
  if (!list.data) return null;
  return (
    <div role="status" className="mx-6 mb-2 flex items-center gap-3 rounded-[var(--radius)] border border-border bg-surface-2 px-3 py-2 text-sm">
      {!e ? <span className="text-fg-muted">{t('export.expired')}</span>
        : e.status === 'ready' ? <>
          <span>{t('export.ready', { name: e.fileName })}</span>
          <a className="font-medium text-accent hover:underline" href={api.url(`/grids/${gridId}/exports/${e.id}/download`)}>{t('export.download')}</a>
        </>
          : e.status === 'failed' ? <span className="text-negative">{e.error ?? t('export.failed')}</span>
            : <span className="text-fg-muted">{t('export.pending')}</span>}
      <button type="button" className="ml-auto text-xs text-fg-muted hover:text-fg" onClick={onDismiss}>{t('common.close')}</button>
    </div>
  );
}

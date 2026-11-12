'use client';
// Phase 7 — B3 table instructions, B8 file groups, B10 export options (snippets, background export of large grids).
import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { GRID_INSTRUCTIONS_MAX, type FileDTO, type GridDetailDTO, type GridExportDTO, type GridOverlayDTO, type GridRowDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, DialogFooter, Notice, Textarea, buttonVariants } from '@/components/ui';
import { ExportMenu } from '@/components/files-p7/ExportMenu';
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
        <form method="post" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Textarea value={text} readOnly={!canEdit} maxLength={GRID_INSTRUCTIONS_MAX} onChange={(e) => setText(e.target.value)}
            placeholder={t('instructions.placeholder')} className="min-h-36" aria-label={t('instructions.title')} />
          <p className="text-xs text-fg-muted">{t('instructions.rerunHint')}</p>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
            {canEdit && <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>}
          </DialogFooter>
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
      ? api.get<FileDTO[]>(`/projects/${grid.projectId}/files?limit=1000`)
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
            <div className="eyebrow mb-2">{t('group.inGroup')}</div>
            <ul className="space-y-1">
              {grouped.map((g) => (
                <li key={g.fileId} className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-raised py-1 pl-3 pr-1 text-ui">
                  <span className="truncate">{g.fileName}</span>
                  <Button variant="ghost" size="sm" loading={remove.isPending && remove.variables === g.fileId} onClick={() => remove.mutate(g.fileId)}>{t('group.remove')}</Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="eyebrow mb-2">{t('group.add')}</div>
        <ul className="max-h-64 overflow-auto rounded-md border border-border p-1">
          {candidates.map((f) => (
            <li key={f.id}>
              <label className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1 text-ui transition-colors hover:bg-surface-2">
                <Check checked={picked.includes(f.id)} onChange={() => setPicked((p) => (p.includes(f.id) ? p.filter((x) => x !== f.id) : [...p, f.id]))} />
                <span className="truncate">{f.name}</span>
                {grid.rows.some((r) => r.fileId === f.id) && <span className="ml-auto shrink-0 text-2xs text-fg-subtle">{t('group.ownRow')}</span>}
              </label>
            </li>
          ))}
          {!candidates.length && <li className="px-2 py-3 text-center text-xs text-fg-subtle">{t('group.none')}</li>}
        </ul>
        <p className="mt-2 text-xs text-fg-muted">{t('group.hint')}</p>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('common.close')}</Button>
          <Button disabled={!picked.length} loading={add.isPending} onClick={() => add.mutate()}>{t('group.submit', { n: picked.length })}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ExportDialog({ grid, projectId, cellLimit, open, onOpenChange }: {
  grid: GridDetailDTO; projectId?: string; cellLimit: number; open: boolean; onOpenChange: (o: boolean) => void;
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
        <form method="post" className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Field label={t('export.format')}>
            <Select value={format} onChange={(e) => setFormat(e.target.value as 'csv' | 'xlsx')}>
              <option value="xlsx">Excel (.xlsx)</option>
              <option value="csv">CSV (.csv)</option>
            </Select>
          </Field>
          <label className="flex cursor-pointer items-start gap-2.5 text-ui">
            <Check checked={snippets} onChange={(e) => setSnippets(e.target.checked)} className="mt-0.5" />
            <span className="text-fg">{t('export.snippets')}<span className="mt-0.5 block text-xs text-fg-muted">{t('export.snippetsHint')}</span></span>
          </label>
          {background && <Notice tone="neutral">{t('export.background', { n: cells })}</Notice>}
          <DialogFooter className="justify-between">
            {/* Other formats (Word, PowerPoint, PDF): the shared "Export as…" menu. */}
            <ExportMenu source={{ kind: 'grid', gridId: grid.id }} projectId={projectId} className="-ml-2" />
            <div className="ml-auto flex items-center gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
              <Button type="submit" loading={start.isPending}><Download className="h-4 w-4" />{background ? t('export.prepare') : t('export.download')}</Button>
            </div>
          </DialogFooter>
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
    <Notice
      tone={e?.status === 'failed' ? 'critical' : e?.status === 'ready' ? 'success' : 'neutral'}
      className="mx-4 mb-2 sm:mx-8"
      onDismiss={onDismiss}
      action={e?.status === 'ready' && (
        <a className={buttonVariants({ variant: 'secondary', size: 'sm' })} href={api.url(`/grids/${gridId}/exports/${e.id}/download`)}>
          <Download className="h-4 w-4" />{t('export.download')}
        </a>
      )}
    >
      <span className="text-fg">
        {!e ? t('export.expired')
          : e.status === 'ready' ? t('export.ready', { name: e.fileName })
            : e.status === 'failed' ? (e.error ?? t('export.failed'))
              : t('export.pending')}
      </span>
    </Notice>
  );
}

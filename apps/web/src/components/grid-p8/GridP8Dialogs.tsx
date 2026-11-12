'use client';
// Phase 8 — G (G21): per-column answer language and folder → file groups.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  GRID_ANSWER_LANGUAGES, GRID_ANSWER_LANGUAGE_NAMES,
  type FolderDTO, type GridAnswerLanguage, type GridColumnDTO, type GridColumnLanguagesDTO, type GroupFolderResultDTO,
} from '@edura/shared';
import { Button, Dialog, DialogContent } from '@/components/ui';
import { api } from '@/lib/api';
import { Check, Field, Select, errMsg } from '@/components/vault/shared';

export function useColumnLanguages(gridId: string, enabled = true) {
  return useQuery({
    queryKey: ['grid-column-languages', gridId],
    queryFn: () => api.get<GridColumnLanguagesDTO>(`/grids/${gridId}/columns/languages`),
    enabled,
    staleTime: 30_000,
  });
}

export function ColumnLanguageDialog({ gridId, column, onOpenChange, onSaved }: {
  gridId: string; column: GridColumnDTO | null; onOpenChange: (o: boolean) => void; onSaved: () => void;
}) {
  const t = useTranslations('gridP8.language');
  const langs = useColumnLanguages(gridId, !!column);
  const current = column ? langs.data?.columns.find((c) => c.columnId === column.id)?.language ?? null : null;
  const [value, setValue] = useState<GridAnswerLanguage | ''>('');
  const [rerun, setRerun] = useState(true);
  useEffect(() => { if (column) { setValue(current ?? ''); setRerun(true); } }, [column, current]);
  const save = useMutation({
    mutationFn: () => api.patch<GridColumnLanguagesDTO>(`/grids/${gridId}/columns/${column!.id}/language`, { language: value || null, rerun }),
    onSuccess: () => { toast.success(t('saved')); langs.refetch(); onSaved(); onOpenChange(false); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  return (
    <Dialog open={!!column} onOpenChange={onOpenChange}>
      <DialogContent title={t('title', { column: column?.title ?? '' })} description={t('description')} className="w-[min(460px,calc(100vw-32px))]">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field label={t('label')}>
            <Select value={value} onChange={(e) => setValue(e.target.value as GridAnswerLanguage | '')} aria-label={t('label')}>
              <option value="">{t('default')}</option>
              {GRID_ANSWER_LANGUAGES.map((l) => <option key={l} value={l}>{GRID_ANSWER_LANGUAGE_NAMES[l]}</option>)}
            </Select>
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Check checked={rerun} onChange={(e) => setRerun(e.target.checked)} />{t('rerun')}
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button type="submit" loading={save.isPending}>{t('save')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function GroupFolderDialog({ gridId, projectId, open, onOpenChange, onDone }: {
  gridId: string; projectId: string; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void;
}) {
  const t = useTranslations('gridP8.groupFolder');
  const folders = useQuery({ queryKey: ['project-folders', projectId], queryFn: () => api.get<FolderDTO[]>(`/projects/${projectId}/folders`), enabled: open });
  const [folderId, setFolderId] = useState('');
  const [mode, setMode] = useState<'folder' | 'subfolders'>('folder');
  useEffect(() => { if (open) { setFolderId(''); setMode('folder'); } }, [open]);
  /** "Parent / Child" labels in tree order. */
  const options = useMemo(() => {
    const list = folders.data ?? [];
    const byId = new Map(list.map((f) => [f.id, f]));
    const path = (f: FolderDTO, depth = 0): string => (f.parentId && byId.has(f.parentId) && depth < 20 ? `${path(byId.get(f.parentId)!, depth + 1)} / ` : '') + f.name;
    return list.map((f) => ({ id: f.id, label: path(f), hasChildren: list.some((c) => c.parentId === f.id) })).sort((a, b) => a.label.localeCompare(b.label));
  }, [folders.data]);
  const chosen = options.find((o) => o.id === folderId);
  const go = useMutation({
    mutationFn: () => api.post<GroupFolderResultDTO>(`/grids/${gridId}/group-folder`, { folderId, mode }),
    onSuccess: (r) => { toast.success(t('done', { n: r.groups.length })); onDone(); onOpenChange(false); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')} className="w-[min(520px,calc(100vw-32px))]">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (folderId) go.mutate(); }}>
          <Field label={t('folder')}>
            <Select value={folderId} onChange={(e) => setFolderId(e.target.value)} aria-label={t('folder')}>
              <option value="">{folders.isLoading ? '…' : t('choose')}</option>
              {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </Select>
          </Field>
          {folders.data && !options.length && <p className="text-xs text-fg-subtle">{t('noFolders')}</p>}
          <fieldset className="space-y-1.5 text-sm">
            <legend className="mb-1 text-xs font-medium text-fg-muted">{t('mode')}</legend>
            <label className="flex items-start gap-2"><input type="radio" name="group-mode" checked={mode === 'folder'} onChange={() => setMode('folder')} className="mt-1" />{t('modeFolder')}</label>
            <label className="flex items-start gap-2"><input type="radio" name="group-mode" checked={mode === 'subfolders'} disabled={!!chosen && !chosen.hasChildren} onChange={() => setMode('subfolders')} className="mt-1" />{t('modeSubfolders')}</label>
          </fieldset>
          <p className="text-xs text-fg-muted">{t('hint')}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button type="submit" disabled={!folderId} loading={go.isPending}>{t('submit')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

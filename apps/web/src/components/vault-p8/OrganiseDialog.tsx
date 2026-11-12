'use client';
// Phase 8 — G (G6): "Organise this Vault" — describe how to organise the project, review the proposed folder moves and
// renames, tick the ones to apply. Nothing changes until "Apply selected".
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, FolderInput, FolderPlus, PencilLine, Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { FolderDTO, OrganiseOperation, OrganisePlanDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { Check, errMsg } from '@/components/vault/shared';
import { useFeature } from '@/lib/features';

const ICON = { create_folder: FolderPlus, move_file: FolderInput, move_folder: FolderInput, rename_file: PencilLine, rename_folder: PencilLine } as const;

/** Button + dialog; place it in the Vault project toolbar (edit access only). */
export function OrganiseVaultButton({ projectId, folders, canEdit }: { projectId: string; folders?: FolderDTO[]; canEdit: boolean }) {
  const t = useTranslations('vaultP8.organise');
  const on = useFeature('vault_organise');
  const [open, setOpen] = useState(false);
  if (!on || !canEdit) return null;
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}><Sparkles className="h-3.5 w-3.5" />{t('button')}</Button>
      <OrganiseDialog projectId={projectId} folders={folders} open={open} onOpenChange={setOpen} />
    </>
  );
}

export function OrganiseDialog({ projectId, folders = [], open, onOpenChange }: { projectId: string; folders?: FolderDTO[]; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('vaultP8.organise');
  const qc = useQueryClient();
  const [instruction, setInstruction] = useState('');
  const [plan, setPlan] = useState<OrganisePlanDTO | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => { if (!open) { setPlan(null); setPicked(new Set()); } }, [open]);

  const folderName = (id: string | null | undefined, ref?: string | null) => {
    if (ref) {
      const c = plan?.operations.find((o): o is Extract<OrganiseOperation, { op: 'create_folder' }> => o.op === 'create_folder' && o.ref === ref);
      return c?.name ?? t('newFolder');
    }
    if (!id) return t('root');
    return folders.find((f) => f.id === id)?.name ?? t('folder');
  };
  const describe = (o: OrganiseOperation) => {
    switch (o.op) {
      case 'create_folder': return t('ops.create', { name: o.name, parent: folderName(o.parentId, o.parentRef) });
      case 'move_file': return t('ops.moveFile', { file: o.fileName, to: folderName(o.folderId, o.folderRef) });
      case 'move_folder': return t('ops.moveFolder', { folder: o.folderName, to: folderName(o.parentId, o.parentRef) });
      case 'rename_file': return t('ops.renameFile', { from: o.fileName, to: o.name });
      case 'rename_folder': return t('ops.renameFolder', { from: o.folderName, to: o.name });
    }
  };

  const propose = useMutation({
    mutationFn: () => api.post<OrganisePlanDTO>(`/projects/${projectId}/organise/plan`, { instruction: instruction.trim() }),
    onSuccess: (p) => { setPlan(p); setPicked(new Set(p.operations.filter((o) => o.op !== 'create_folder').map((o) => o.id))); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const apply = useMutation({
    mutationFn: () => api.post<OrganisePlanDTO>(`/projects/${projectId}/organise/plans/${plan!.id}/apply`, { operationIds: [...picked] }),
    onSuccess: (p) => {
      const r = p.result;
      toast.success(t('applied', { n: r?.applied.length ?? 0 }), r?.skipped.length ? { description: t('skipped', { n: r.skipped.length }) } : undefined);
      void qc.invalidateQueries({ queryKey: ['project-files', projectId] });
      void qc.invalidateQueries({ queryKey: ['project-folders', projectId] });
      void qc.invalidateQueries({ queryKey: ['project', projectId] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const discard = useMutation({
    mutationFn: () => api.post<void>(`/projects/${projectId}/organise/plans/${plan!.id}/discard`),
    onSuccess: () => setPlan(null),
  });
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')} className="w-[min(720px,calc(100vw-32px))]">
        {!plan ? (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (instruction.trim().length >= 3) propose.mutate(); }}>
            <Textarea value={instruction} onChange={(e) => setInstruction(e.target.value)} maxLength={2000} className="min-h-24"
              placeholder={t('placeholder')} aria-label={t('instruction')} autoFocus />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
              <Button type="submit" loading={propose.isPending} disabled={instruction.trim().length < 3}><Sparkles className="h-3.5 w-3.5" />{t('propose')}</Button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <p className="text-sm">{plan.summary}</p>
            {plan.operations.length === 0 ? <p className="text-sm text-fg-muted">{t('nothing')}</p> : (
              <>
                <div className="flex items-center gap-2 text-xs text-fg-muted">
                  <button type="button" className="hover:text-fg" onClick={() => setPicked(new Set(plan.operations.map((o) => o.id)))}>{t('all')}</button>
                  <span>·</span>
                  <button type="button" className="hover:text-fg" onClick={() => setPicked(new Set())}>{t('none')}</button>
                  <span className="ml-auto">{t('selected', { n: picked.size, total: plan.operations.length })}</span>
                </div>
                <ul className="max-h-[50vh] space-y-1 overflow-y-auto rounded-md border border-border p-1">
                  {plan.operations.map((o) => {
                    const Icon = ICON[o.op];
                    return (
                      <li key={o.id}>
                        <label className="flex items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-surface-2">
                          <Check checked={picked.has(o.id)} onChange={() => toggle(o.id)} className="mt-1" />
                          <Icon className="mt-0.5 h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block">{describe(o)}</span>
                            {o.reason && <span className="block text-xs text-fg-subtle">{o.reason}</span>}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <p className="flex items-center gap-1 text-xs text-fg-muted"><ArrowRight className="h-3 w-3" />{t('foldersHint')}</p>
              </>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" loading={discard.isPending} onClick={() => discard.mutate()}>{t('discard')}</Button>
              <Button type="button" disabled={!picked.size} loading={apply.isPending} onClick={() => apply.mutate()}>{t('apply')}</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

'use client';
/**
 * Phase 8 — F: "Edit with AI" on a Vault Word, Excel or PowerPoint file. The model proposes changes (shown before
 * and after, each can be left out); applying writes a NEW version with the formatting kept and the original untouched.
 * Also lists the file's versions (download, restore as the newest).
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Download, History, RotateCcw, Sparkles, Wand2 } from 'lucide-react';
import { isOfficeEditFormat, type FileDTO, type FileVersionDTO, type OfficeEditDTO } from '@edura/shared';
import { Badge, Button, Card, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { useFeature } from '@/lib/features';
import { cn, formatBytes } from '@/lib/utils';
import { Check, ErrorNote, Skeleton, errMsg, timeAgo } from '@/components/vault/shared';

export const canEditInPlace = (ext: string | null | undefined) => isOfficeEditFormat(ext);

export function OfficeEditPanel({ file, canEdit }: { file: FileDTO; canEdit: boolean }) {
  const t = useTranslations('officeP8.edit');
  const enabled = useFeature('office_editing');
  const qc = useQueryClient();
  const [instructions, setInstructions] = useState('');
  const [proposal, setProposal] = useState<OfficeEditDTO | null>(null);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());

  const versions = useQuery({ queryKey: ['file-versions', file.id], queryFn: () => api.get<FileVersionDTO[]>(`/office-p8/files/${file.id}/versions`) });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['file-versions', file.id] });
    qc.invalidateQueries({ queryKey: ['project-files'] });
    qc.invalidateQueries({ queryKey: ['files'] });
  };

  const propose = useMutation({
    mutationFn: () => api.post<{ edit: OfficeEditDTO }>(`/office-p8/files/${file.id}/edits`, { instructions: instructions.trim() }),
    onSuccess: (r) => { setProposal(r.edit); setExcluded(new Set()); if (!r.edit.changes.length) toast.info(t('noChanges')); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const apply = useMutation({
    mutationFn: () => api.post<{ file: FileDTO; version: number }>(`/office-p8/edits/${proposal!.id}/apply`, {
      changes: proposal!.changes.map((_, i) => i).filter((i) => !excluded.has(i)),
    }),
    onSuccess: (r) => { toast.success(t('applied', { name: r.file.name, version: r.version })); setProposal(null); setInstructions(''); refresh(); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const discard = useMutation({
    mutationFn: () => api.post<OfficeEditDTO>(`/office-p8/edits/${proposal!.id}/discard`),
    onSuccess: () => setProposal(null),
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const restore = useMutation({
    mutationFn: (fileId: string) => api.post<{ file: FileDTO; version: number }>(`/office-p8/files/${fileId}/restore`),
    onSuccess: (r) => { toast.success(t('restored', { version: r.version })); refresh(); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });

  const chosen = proposal ? proposal.changes.length - excluded.size : 0;
  const toggle = (i: number) => setExcluded((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });

  return (
    <div className="space-y-5">
      {enabled && canEdit && canEditInPlace(file.ext) && (
        <Card className="space-y-3 p-4">
          <div className="flex items-center gap-2 text-sm font-medium"><Wand2 className="h-4 w-4 text-accent" />{t('title')}</div>
          <p className="text-xs text-fg-muted">{t('intro')}</p>
          {!proposal ? (
            <>
              <Textarea
                value={instructions}
                maxLength={8000}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder={file.ext === 'xlsx' ? t('placeholderXlsx') : t('placeholder')}
                className="min-h-20"
                aria-label={t('title')}
              />
              <div className="flex justify-end">
                <Button size="sm" loading={propose.isPending} disabled={instructions.trim().length < 3} onClick={() => propose.mutate()}>
                  {!propose.isPending && <Sparkles className="h-3.5 w-3.5" />}{t('propose')}
                </Button>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="rounded-[var(--radius)] bg-surface-2 px-3 py-2 text-sm">{proposal.summary}</div>
              {proposal.changes.length > 0 && (
                <ol className="max-h-[420px] space-y-2 overflow-auto pr-1">
                  {proposal.changes.map((c, i) => (
                    <li key={`${c.target}-${c.op}`} className={cn('rounded-[var(--radius)] border border-border p-2.5 text-xs', excluded.has(i) && 'opacity-50')}>
                      <label className="mb-1.5 flex cursor-pointer items-center gap-2">
                        <Check checked={!excluded.has(i)} onChange={() => toggle(i)} aria-label={t('include')} />
                        <Badge>{t(`op.${c.op}`)}</Badge>
                        <span className="font-mono text-[11px] text-fg-subtle">{c.target}</span>
                        {c.reason && <span className="truncate text-fg-muted">· {c.reason}</span>}
                      </label>
                      {c.op !== 'insert_after' && c.before && <div className="whitespace-pre-wrap rounded bg-negative/10 px-2 py-1 text-fg line-through decoration-negative/60">{c.before}</div>}
                      {c.op !== 'delete' && c.after && <div className="mt-1 whitespace-pre-wrap rounded bg-positive/10 px-2 py-1 text-fg">{c.after}</div>}
                    </li>
                  ))}
                </ol>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-fg-subtle">{t('newVersionNote')}</span>
                <div className="flex gap-2">
                  <Button variant="secondary" size="sm" loading={discard.isPending} disabled={apply.isPending} onClick={() => discard.mutate()}>{t('discard')}</Button>
                  <Button size="sm" loading={apply.isPending} disabled={!chosen || discard.isPending} onClick={() => apply.mutate()}>{t('apply', { count: chosen })}</Button>
                </div>
              </div>
            </div>
          )}
        </Card>
      )}

      <section>
        <h3 className="mb-2 flex items-center gap-2 text-sm font-medium"><History className="h-4 w-4 text-fg-muted" />{t('versions')}</h3>
        {versions.isLoading ? <Skeleton className="h-16 w-full" /> : versions.isError ? <ErrorNote error={versions.error} onRetry={() => versions.refetch()} /> : (
          (versions.data ?? []).length <= 1 ? <p className="text-sm text-fg-muted">{t('noVersions')}</p> : (
            <ol className="divide-y divide-border rounded-[var(--radius)] border border-border">
              {versions.data!.map((v) => (
                <li key={v.fileId} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <span className="w-8 shrink-0 font-medium">v{v.version}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{v.name}{v.current && <Badge tone="accent" className="ml-2">{t('thisFile')}</Badge>}{v.latest && <Badge tone="positive" className="ml-2">{t('latest')}</Badge>}</span>
                    <span className="block truncate text-xs text-fg-muted">
                      {t(`operation.${v.operation}`)}{v.summary ? ` · ${v.summary}` : ''} · {v.createdByName ?? ''} · {timeAgo(v.createdAt)} · {formatBytes(v.sizeBytes)}
                    </span>
                  </span>
                  <a href={api.url(`/files/${v.fileId}/content`)} download={v.name} aria-label={t('download')} className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg"><Download className="h-3.5 w-3.5" /></a>
                  {canEdit && !v.latest && (
                    <button type="button" aria-label={t('restore')} title={t('restore')} disabled={restore.isPending}
                      onClick={() => { if (window.confirm(t('restoreConfirm', { version: v.version }))) restore.mutate(v.fileId); }}
                      className="rounded p-1 text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50">
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  )}
                </li>
              ))}
            </ol>
          )
        )}
      </section>
    </div>
  );
}

'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FilePlus2, Play, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { ChronologyDetailDTO, ChronologySourceDTO, ProjectDTO } from '@edura/shared';
import { Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Field, Select, Skeleton, SkeletonRows } from '@/components/ui';
import { FilePicker } from '@/components/vault/FilePicker';
import { FileIcon } from '@/components/vault/shared';
import { api } from '@/lib/api';
import { errText, SourceStatusBadge, when } from './shared';

function AddSourcesDialog({ chronology, open, onOpenChange }: { chronology: ChronologyDetailDTO; open: boolean; onOpenChange: (v: boolean) => void }) {
  const t = useTranslations('chronologies.sources');
  const tc = useTranslations('common');
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState(chronology.projectId ?? '');
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  const [extract, setExtract] = useState(true);
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });
  const add = useMutation({
    mutationFn: () => api.post<{ added: number; queued: number }>(`/chronologies/${chronology.id}/sources`, {
      ...(all ? { projectId } : { fileIds }), extract,
    }),
    onSuccess: (r) => {
      toast.success(r.added ? (r.queued ? t('addedExtracting', { count: r.added }) : t('added', { count: r.added })) : t('alreadySources'));
      for (const k of ['chronology-sources', 'chronology']) void qc.invalidateQueries({ queryKey: [k, chronology.id] });
      onOpenChange(false); setFileIds([]); setAll(false);
    },
    onError: (e) => toast.error(errText(e, t('addError'))),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('addSources')} description={t('addDescription')} className="w-[min(640px,calc(100vw-32px))]">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <Field label={t('vaultProject')} htmlFor="src-project">
            <Select id="src-project" value={projectId} onChange={(e) => { setProjectId(e.target.value); setFileIds([]); }}>
              <option value="">{t('chooseProject')}</option>
              {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === chronology.projectId ? ` ${t('thisChronology')}` : ''}</option>)}
            </Select>
          </Field>
          {projectId && (
            <>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={all} onCheckedChange={(v) => setAll(v === true)} />
                {t('addAll')}
              </label>
              {!all && <FilePicker projectId={projectId} selected={fileIds} onChange={setFileIds} maxHeight={240} />}
            </>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={extract} onCheckedChange={(v) => setExtract(v === true)} />
            {t('extractNow')}
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" disabled={!projectId || (!all && !fileIds.length)} loading={add.isPending}>{t('add')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function SourcesTab({ chronology, canEdit, onFilter }: { chronology: ChronologyDetailDTO; canEdit: boolean; onFilter(fileId: string): void }) {
  const t = useTranslations('chronologies.sources');
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const busy = chronology.status === 'extracting' || chronology.status === 'analyzing';
  const sources = useQuery({
    queryKey: ['chronology-sources', chronology.id],
    queryFn: () => api.get<ChronologySourceDTO[]>(`/chronologies/${chronology.id}/sources`),
    refetchInterval: (q) => (busy || q.state.data?.some((s) => s.fileStatus !== 'ready' && s.fileStatus !== 'failed') ? 4000 : false),
  });
  const extract = useMutation({
    mutationFn: () => api.post<{ queued: number }>(`/chronologies/${chronology.id}/extract`),
    onSuccess: (r) => { toast.success(t('extractingFiles', { count: r.queued })); void qc.invalidateQueries({ queryKey: ['chronology', chronology.id] }); },
    onError: (e) => toast.error(errText(e, t('extractError'))),
  });
  const remove = useMutation({
    mutationFn: (fileId: string) => api.del(`/chronologies/${chronology.id}/sources/${fileId}`),
    onSuccess: () => { for (const k of ['chronology-sources', 'chronology', 'chronology-facts', 'chronology-inconsistencies']) void qc.invalidateQueries({ queryKey: [k, chronology.id] }); },
    onError: (e) => toast.error(errText(e, t('removeError'))),
  });
  const pending = (sources.data ?? []).filter((s) => s.status === 'pending').length;

  return (
    <div className="mx-auto max-w-4xl px-4 py-5 sm:px-6">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm text-fg-muted">{t('intro')}</p>
        {canEdit && pending > 0 && <Button variant="secondary" onClick={() => extract.mutate()} loading={extract.isPending} disabled={busy}><Play className="h-4 w-4" />{t('extractPending', { count: pending })}</Button>}
        {canEdit && <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" />{t('addSources')}</Button>}
      </div>
      {sources.isLoading ? <SkeletonRows rows={4} /> : !sources.data?.length ? (
        <EmptyState title={t('noSources')} description={t('noSourcesDescription')} action={canEdit ? <Button onClick={() => setOpen(true)}><FilePlus2 className="h-4 w-4" />{t('addSources')}</Button> : undefined} />
      ) : (
        <Card className="divide-y divide-border">
          {sources.data.map((s) => (
            <div key={s.fileId} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <FileIcon ext={s.ext} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium" title={s.name}>{s.name}</div>
                <div className="text-xs text-fg-muted">
                  {s.fileStatus !== 'ready' ? t('fileStatus', { status: s.fileStatus }) : s.status === 'done' ? `${t('factsCount', { count: s.factCount })} · ${when(s.processedAt)}` : t('addedOn', { date: when(s.createdAt) })}
                </div>
                {s.error && <div className="mt-0.5 text-xs text-negative">{s.error}</div>}
              </div>
              <SourceStatusBadge status={s.status} />
              {s.status === 'done' && s.factCount > 0 && <Button size="sm" variant="ghost" onClick={() => onFilter(s.fileId)}>{t('showFacts')}</Button>}
              {canEdit && (
                <Button size="sm" variant="ghost" aria-label={t('removeNamed', { name: s.name })} disabled={s.status === 'extracting'}
                  onClick={() => { if (confirm(t('confirmRemove', { name: s.name }))) remove.mutate(s.fileId); }}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          ))}
        </Card>
      )}
      {open && <AddSourcesDialog chronology={chronology} open={open} onOpenChange={setOpen} />}
    </div>
  );
}

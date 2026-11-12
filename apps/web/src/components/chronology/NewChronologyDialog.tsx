'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { ChronologyDetailDTO, ProjectDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Field, Input, Select, Textarea } from '@/components/ui';
import { FilePicker } from '@/components/vault/FilePicker';
import { api } from '@/lib/api';
import { errText } from './shared';

interface MatterOption { id: string; name: string; clientName?: string; projectId?: string | null }

/** Name, perspective, matter / Vault project, and the files that make up the record. */
export function NewChronologyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const t = useTranslations('chronologies.newDialog');
  const tc = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [perspective, setPerspective] = useState('');
  const [matterId, setMatterId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [fileIds, setFileIds] = useState<string[]>([]);

  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });
  const matters = useQuery({
    queryKey: ['matters', 'for-chronologies'],
    queryFn: () => api.get<MatterOption[]>('/matters'),
    enabled: open, retry: false,
  });
  const matterList = Array.isArray(matters.data) ? matters.data : [];

  // Picking a matter selects its Vault project.
  useEffect(() => {
    const m = matterList.find((x) => x.id === matterId);
    if (m?.projectId && !projectId) setProjectId(m.projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matterId]);
  useEffect(() => setFileIds([]), [projectId]);

  const reset = () => { setName(''); setDescription(''); setPerspective(''); setMatterId(''); setProjectId(''); setFileIds([]); };

  const create = useMutation({
    mutationFn: () => api.post<ChronologyDetailDTO>('/chronologies', {
      name: name.trim(), description, perspective,
      ...(matterId ? { matterId } : {}), ...(projectId ? { projectId } : {}),
      ...(fileIds.length ? { fileIds } : {}),
    }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ['chronologies'] });
      toast.success(fileIds.length ? t('extracting', { count: fileIds.length }) : t('created'));
      onOpenChange(false); reset();
      router.push(`/chronologies/${c.id}`);
    },
    onError: (e) => toast.error(errText(e, t('createError'))),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}>
      <DialogContent title={t('title')} description={t('description')} className="w-[min(640px,calc(100vw-32px))]">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
          <Field label={t('name')} htmlFor="chr-name">
            <Input id="chr-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} required maxLength={200} autoFocus />
          </Field>
          <Field label={t('perspective')} htmlFor="chr-persp" hint={t('perspectiveHint')}>
            <Textarea id="chr-persp" value={perspective} onChange={(e) => setPerspective(e.target.value)} rows={2} maxLength={4000} placeholder={t('perspectivePlaceholder')} />
          </Field>
          <Field label={t('descriptionLabel')} htmlFor="chr-desc">
            <Input id="chr-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('matter')} htmlFor="chr-matter">
              <Select id="chr-matter" value={matterId} onChange={(e) => setMatterId(e.target.value)} disabled={!matterList.length}>
                <option value="">{t('none')}</option>
                {matterList.map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
              </Select>
            </Field>
            <Field label={t('vaultProject')} htmlFor="chr-project">
              <Select id="chr-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">{t('none')}</option>
                {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          </div>
          {projectId ? (
            <Field label={fileIds.length ? t('documentsSelected', { count: fileIds.length }) : t('documents')} hint={t('documentsHint')}>
              <FilePicker projectId={projectId} selected={fileIds} onChange={setFileIds} maxHeight={220} />
            </Field>
          ) : (
            <p className="text-xs text-fg-muted">{t('chooseProject')}</p>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" disabled={!name.trim()} loading={create.isPending}>{fileIds.length ? t('createExtract') : t('create')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

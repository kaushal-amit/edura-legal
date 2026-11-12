'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, UploadCloud, X } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { ContractDetailDTO, PlaybookDTO, ProjectDTO } from '@edura/shared';
import { Button, Checkbox, Dialog, DialogContent, Field, Select } from '@/components/ui';
import { api } from '@/lib/api';
import { cn, formatBytes } from '@/lib/utils';
import { errText } from './shared';

const ACCEPT = '.pdf,.docx,.doc,.txt,.md,.rtf,.html';

/** Upload a contract: file + optional playbook (auto-detected when left blank), project/matter, start review. */
export function UploadContractDialog({ open, onOpenChange, defaultMatterId }: { open: boolean; onOpenChange: (v: boolean) => void; defaultMatterId?: string }) {
  const t = useTranslations('contracts.uploadDialog');
  const tc = useTranslations('common');
  const router = useRouter();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [playbookId, setPlaybookId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [matterId, setMatterId] = useState(defaultMatterId ?? '');
  const [autoReview, setAutoReview] = useState(true);

  const playbooks = useQuery({ queryKey: ['playbooks'], queryFn: () => api.get<PlaybookDTO[]>('/playbooks'), enabled: open });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });
  const matters = useQuery({
    queryKey: ['matters', 'for-contracts'],
    queryFn: () => api.get<Array<{ id: string; name: string; clientName?: string }>>('/matters'),
    enabled: open, retry: false,
  });

  const reset = () => { setFile(null); setPlaybookId(''); setProjectId(''); setMatterId(defaultMatterId ?? ''); setAutoReview(true); };

  const upload = useMutation({
    mutationFn: () => api.upload<ContractDetailDTO>('/contracts', [file!], {
      ...(playbookId ? { playbookId } : {}), ...(projectId ? { projectId } : {}), ...(matterId ? { matterId } : {}),
      autoReview: autoReview ? 'true' : 'false',
    }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: ['contracts'] });
      toast.success(c.status === 'reviewing' ? t('uploadedReviewing', { playbook: c.playbookName ?? t('thePlaybook') }) : t('uploaded'));
      onOpenChange(false); reset();
      router.push(`/contracts/${c.id}`);
    },
    onError: (e) => toast.error(errText(e, t('uploadFailed'))),
  });

  const pick = (f: File | undefined | null) => { if (f) setFile(f); };

  return (
    <Dialog open={open} onOpenChange={(v) => { onOpenChange(v); if (!v) reset(); }}>
      <DialogContent title={t('title')} description={t('description')}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (file) upload.mutate(); }}>
          {file ? (
            <div className="flex items-center gap-3 rounded-md border border-border bg-surface-2 px-3 py-2.5">
              <FileUp className="h-4 w-4 shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{file.name}</div>
                <div className="text-xs text-fg-muted">{formatBytes(file.size)}</div>
              </div>
              <Button type="button" variant="ghost" size="icon" aria-label={t('removeFile')} onClick={() => setFile(null)}><X className="h-4 w-4" /></Button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => input.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]); }}
              className={cn('flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]',
                drag ? 'border-accent bg-accent-soft' : 'border-border-strong hover:bg-surface-2')}
            >
              <UploadCloud className="h-6 w-6 text-fg-subtle" />
              <span className="text-sm font-medium">{t('dropHere')}</span>
              <span className="text-xs text-fg-muted">{t('fileTypes')}</span>
            </button>
          )}
          <input ref={input} type="file" accept={ACCEPT} className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />

          <Field label={t('playbook')} htmlFor="pb" hint={t('playbookHint')}>
            <Select id="pb" value={playbookId} onChange={(e) => setPlaybookId(e.target.value)}>
              <option value="">{t('autoDetect')}</option>
              {(playbooks.data ?? []).map((p) => <option key={p.id} value={p.id}>{t('playbookOption', { name: p.name, count: p.ruleCount })}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('projectLabel')} htmlFor="proj">
              <Select id="proj" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">{t('none')}</option>
                {(projects.data ?? []).filter((p) => p.permission !== 'view').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <Field label={t('matterLabel')} htmlFor="matter">
              <Select id="matter" value={matterId} onChange={(e) => setMatterId(e.target.value)} disabled={!Array.isArray(matters.data) || !matters.data.length}>
                <option value="">{t('none')}</option>
                {(Array.isArray(matters.data) ? matters.data : []).map((m) => <option key={m.id} value={m.id}>{m.name}{m.clientName ? ` (${m.clientName})` : ''}</option>)}
              </Select>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={autoReview} onCheckedChange={(v) => setAutoReview(v === true)} aria-label={t('startReview')} />
            {t('startReview')}
          </label>
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button type="submit" disabled={!file} loading={upload.isPending}>{t('upload')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

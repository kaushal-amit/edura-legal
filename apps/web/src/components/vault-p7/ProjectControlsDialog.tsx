'use client';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type { ProjectControlsDTO, ProjectDTO } from '@edura/shared';
import { Button, Dialog, DialogContent, Input } from '@/components/ui';
import { api } from '@/lib/api';
import { isAdminRole, useMe } from '@/lib/hooks';
import { Check, ErrorNote, Field, errMsg } from '@/components/vault/shared';
import { ClientMatterPicker } from './ClientMatterPicker';
import { confirmAsync } from '@/components/common/confirm';

/** Phase 7 — C3/C5/C6: per-project controls (view-only limits, retention, ownership, knowledge base, client matter, exports). */
export function ProjectControlsDialog({ project, open, onOpenChange }: { project: ProjectDTO; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('vaultP7.controls');
  const tc = useTranslations('vaultP7.common');
  const qc = useQueryClient();
  const me = useMe();
  const admin = isAdminRole(me.data?.role);
  const key = ['project-controls', project.id];
  const controls = useQuery({ queryKey: key, enabled: open, queryFn: () => api.get<ProjectControlsDTO>(`/projects/${project.id}/controls`) });
  const [restrict, setRestrict] = useState<boolean | null>(null);
  const [days, setDays] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const c = controls.data;
  const restrictValue = restrict ?? c?.restrictViewers ?? false;
  const daysValue = days ?? (c?.retentionDays != null ? String(c.retentionDays) : '');

  const done = (next: ProjectControlsDTO) => {
    qc.setQueryData(key, next);
    qc.invalidateQueries({ queryKey: ['project', project.id] });
    qc.invalidateQueries({ queryKey: ['projects'] });
    setRestrict(null); setDays(null);
  };
  const save = useMutation({
    mutationFn: () => api.put<ProjectControlsDTO>(`/projects/${project.id}/controls`, {
      restrictViewers: restrictValue, retentionDays: daysValue.trim() === '' ? null : Math.max(1, Math.floor(Number(daysValue))),
    }),
    onSuccess: (n) => { done(n); toast.success(t('saved')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const transfer = useMutation({
    mutationFn: () => api.post<ProjectControlsDTO>(`/projects/${project.id}/transfer`, { email: email.trim() }),
    onSuccess: (n) => { done(n); setEmail(''); toast.success(t('transferred')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const convert = useMutation({
    mutationFn: (isKnowledgeBase: boolean) => api.post<ProjectControlsDTO>(`/projects/${project.id}/convert`, { isKnowledgeBase }),
    onSuccess: (n) => { done(n); toast.success(t('converted')); },
    onError: (e) => toast.error(errMsg(e)),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { setRestrict(null); setDays(null); } onOpenChange(o); }}>
      <DialogContent title={t('title')} description={t('description')} className="max-w-xl">
        {controls.isError ? <ErrorNote error={controls.error} onRetry={() => controls.refetch()} /> : (
          <div className="space-y-5">
            <label className="flex items-start gap-2.5 text-sm">
              <Check checked={restrictValue} onChange={(e) => setRestrict(e.target.checked)} className="mt-0.5" aria-label={t('restrictViewers')} />
              <span><span className="font-medium">{t('restrictViewers')}</span><span className="block text-xs text-fg-muted">{t('restrictViewersHint')}</span></span>
            </label>
            <Field label={t('retention')} hint={t('retentionHint')}>
              <Input type="number" min={1} value={daysValue} placeholder={t('retentionPlaceholder')} onChange={(e) => setDays(e.target.value)} />
            </Field>
            <Field label={t('clientMatter')}>
              <ClientMatterPicker resourceType="project" resourceId={project.id} />
            </Field>
            <div className="flex justify-end"><Button loading={save.isPending} onClick={() => save.mutate()}>{t('save')}</Button></div>

            <hr className="border-border" />
            <section className="space-y-2">
              <h3 className="text-sm font-medium">{t('transferTitle')}</h3>
              <p className="text-xs text-fg-muted">{t('owner')}: {c?.ownerName ?? '…'}. {t('transferHint')}</p>
              <div className="flex gap-2">
                <Input type="email" value={email} placeholder={t('transferEmail')} aria-label={t('transferEmail')} onChange={(e) => setEmail(e.target.value)} />
                <Button
                  variant="secondary" loading={transfer.isPending} disabled={!email.trim()}
                  onClick={() => { void confirmAsync(t('transferConfirm', { email: email.trim() })).then((ok) => { if (ok) transfer.mutate(); }); }}
                >
                  {t('transferBtn')}
                </Button>
              </div>
            </section>

            <hr className="border-border" />
            <section className="space-y-2">
              <h3 className="text-sm font-medium">{t('kbTitle')}</h3>
              <p className="text-xs text-fg-muted">{c?.isKnowledgeBase ? t('kbOn') : t('kbOff')}</p>
              <Button variant="secondary" disabled={!admin || !c} loading={convert.isPending} onClick={() => c && convert.mutate(!c.isKnowledgeBase)}>
                {c?.isKnowledgeBase ? t('convertFromKb') : t('convertToKb')}
              </Button>
              {!admin && <p className="text-xs text-fg-subtle">{t('adminOnly')}</p>}
            </section>

            <hr className="border-border" />
            <div className="flex flex-wrap gap-2">
              <a href={api.url(`/projects/${project.id}/file-log.csv`)} download><Button variant="outline" size="sm"><Download className="h-3.5 w-3.5" />{t('exportLog')}</Button></a>
              <a href={api.url(`/projects/${project.id}/file-audit.csv`)} download><Button variant="outline" size="sm"><Download className="h-3.5 w-3.5" />{t('exportAudit')}</Button></a>
            </div>
            <div className="flex justify-end"><Button variant="ghost" onClick={() => onOpenChange(false)}>{tc('cancel')}</Button></div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

'use client';
// Phase 7 — D1/D3: review parameters (party, paper, round, strictness, precedents) and review mode.
import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Play, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  REVIEW_MAX_PRECEDENTS, REVIEW_PAPER, REVIEW_STRICTNESS,
  type ContractReviewP7DTO, type ProjectDTO, type ReviewMode, type ReviewParams,
} from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Field, Input, Select } from '@/components/ui';
import { FilePicker } from '@/components/vault/FilePicker';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errText } from '../shared';

export function ReviewSetupDialog({ contractId, open, onOpenChange, current, onStarted }: {
  contractId: string; open: boolean; onOpenChange: (v: boolean) => void;
  current: ContractReviewP7DTO | undefined; onStarted: (pending: number) => void;
}) {
  const t = useTranslations('playbookP7');
  const [params, setParams] = useState<ReviewParams>({ party: '', paper: 'unknown', round: 1, strictness: 'balanced', precedentFileIds: [] });
  const [mode, setMode] = useState<ReviewMode>('full');
  const [names, setNames] = useState<Record<string, string>>({});
  const [projectId, setProjectId] = useState('');
  const addNames = useCallback((m: Record<string, string>) => setNames((n) => ({ ...n, ...m })), []);
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectDTO[]>('/projects'), enabled: open });

  useEffect(() => {
    if (!open || !current) return;
    setParams(current.params);
    setMode(current.mode);
    setNames(Object.fromEntries(current.precedentFiles.map((f) => [f.id, f.name])));
  }, [open, current]);

  const start = useMutation({
    mutationFn: () => api.post<{ pending: number }>(`/contracts/${contractId}/p7/review`, { mode, params }),
    onSuccess: (r) => { onOpenChange(false); onStarted(r.pending); },
    onError: (e) => toast.error(errText(e, t('review.startFailed'))),
  });

  const set = <K extends keyof ReviewParams>(k: K, v: ReviewParams[K]) => setParams((p) => ({ ...p, [k]: v }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('review.title')} description={t('review.description')} className="max-w-2xl">
        <form method="post" className="space-y-4" onSubmit={(e) => { e.preventDefault(); start.mutate(); }}>
          <fieldset className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label={t('review.mode')}>
            {(['full', 'redline_only'] as const).map((m) => (
              <label key={m} className={cn('cursor-pointer rounded-md border px-3 py-2.5 text-ui transition-colors', mode === m ? 'border-accent bg-accent-soft ring-1 ring-accent' : 'border-border hover:bg-surface-2')}>
                <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="sr-only" />
                <div className="font-medium">{t(`review.modes.${m}.title`)}</div>
                <div className="text-xs text-fg-muted">{t(`review.modes.${m}.hint`)}</div>
              </label>
            ))}
          </fieldset>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t('review.party')} htmlFor="p7-party" hint={t('review.partyHint')}>
              <Input id="p7-party" value={params.party} onChange={(e) => set('party', e.target.value)} placeholder={t('review.partyPlaceholder')} />
            </Field>
            <Field label={t('review.paper')} htmlFor="p7-paper">
              <Select id="p7-paper" value={params.paper} onChange={(e) => set('paper', e.target.value as ReviewParams['paper'])}>
                {REVIEW_PAPER.map((p) => <option key={p} value={p}>{t(`review.papers.${p}`)}</option>)}
              </Select>
            </Field>
            <Field label={t('review.round')} htmlFor="p7-round">
              <Input id="p7-round" type="number" min={1} max={50} value={params.round} onChange={(e) => set('round', Math.max(1, Math.min(50, Number(e.target.value) || 1)))} />
            </Field>
            <Field label={t('review.strictness')} htmlFor="p7-strict" hint={t(`review.strictnessHint.${params.strictness}`)}>
              <Select id="p7-strict" value={params.strictness} onChange={(e) => set('strictness', e.target.value as ReviewParams['strictness'])}>
                {REVIEW_STRICTNESS.map((s) => <option key={s} value={s}>{t(`review.strictnessLevels.${s}`)}</option>)}
              </Select>
            </Field>
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-fg">{t('review.precedents', { max: REVIEW_MAX_PRECEDENTS })}</div>
            <p className="mb-2 text-xs text-fg-subtle">{t('review.precedentsHint')}</p>
            {params.precedentFileIds.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {params.precedentFileIds.map((id) => (
                  <Badge key={id}>
                    {names[id] ?? t('review.file')}
                    <button type="button" aria-label={t('review.removePrecedent')} onClick={() => set('precedentFileIds', params.precedentFileIds.filter((x) => x !== id))}><X className="h-3 w-3" /></button>
                  </Badge>
                ))}
              </div>
            )}
            <Select aria-label={t('review.project')} value={projectId} onChange={(e) => setProjectId(e.target.value)} className="mb-2">
              <option value="">{t('review.chooseProject')}</option>
              {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            {projectId && (
              <PrecedentPicker projectId={projectId} selected={params.precedentFileIds} onNames={addNames}
                onChange={(ids) => set('precedentFileIds', ids.slice(0, REVIEW_MAX_PRECEDENTS))} />
            )}
          </div>
          <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
            <Button type="submit" loading={start.isPending}>{!start.isPending && <Play className="h-4 w-4" />}{t('review.start')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PrecedentPicker({ projectId, selected, onChange, onNames }: {
  projectId: string; selected: string[]; onChange: (ids: string[]) => void; onNames: (m: Record<string, string>) => void;
}) {
  const files = useQuery({ queryKey: ['files', projectId, { folderId: null, q: '' }], queryFn: () => api.get<Array<{ id: string; name: string }>>(`/projects/${projectId}/files?limit=1000`) });
  useEffect(() => { if (files.data) onNames(Object.fromEntries(files.data.map((f) => [f.id, f.name]))); }, [files.data, onNames]);
  return <FilePicker projectId={projectId} selected={selected} onChange={onChange} maxHeight={160} />;
}

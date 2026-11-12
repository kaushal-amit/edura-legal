'use client';
// Phase 8 - H2 (admin): the seed catalogue of public feeds by regulator and jurisdiction, switched on with one click.
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import type { WatchCatalogueEntryDTO } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Skeleton, Switch } from '@/components/ui';
import { api } from '@/lib/api';
import { errMsg } from './shared';

export function CatalogueDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations('watchP8.catalogue');
  const qc = useQueryClient();
  const [region, setRegion] = useState<string>('all');
  const q = useQuery({ queryKey: ['watch', 'catalogue'], queryFn: () => api.get<WatchCatalogueEntryDTO[]>('/watch/catalogue'), enabled: open });
  const entries = q.data ?? [];
  const regions = useMemo(() => [...new Set(entries.map((e) => e.jurisdiction))], [entries]);
  const shown = region === 'all' ? entries : entries.filter((e) => e.jurisdiction === region);

  const done = (list: WatchCatalogueEntryDTO[]) => {
    qc.setQueryData(['watch', 'catalogue'], list);
    void qc.invalidateQueries({ queryKey: ['watch', 'feeds'] });
    void qc.invalidateQueries({ queryKey: ['watch'] });
  };
  const enable = useMutation({
    mutationFn: (keys: string[]) => api.post<WatchCatalogueEntryDTO[]>('/watch/catalogue/enable', { keys }),
    onSuccess: (d) => { done(d); toast.success(t('enabledToast')); },
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const disable = useMutation({
    mutationFn: (key: string) => api.post<WatchCatalogueEntryDTO[]>(`/watch/catalogue/${key}/disable`),
    onSuccess: done,
    onError: (e) => toast.error(errMsg(e, t('failed'))),
  });
  const off = shown.filter((e) => !e.enabled);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')} className="max-w-[720px]">
        <div className="mb-3 flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={t('region')}>
          {['all', ...regions].map((r) => (
            <button key={r} type="button" role="radio" aria-checked={region === r} onClick={() => setRegion(r)}
              className={`h-7 rounded-full border px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${region === r ? 'border-accent bg-accent-soft text-accent' : 'border-border-strong bg-surface text-fg-muted hover:bg-surface-2 hover:text-fg'}`}>
              {r === 'all' ? t('all') : r}
            </button>
          ))}
          <Button size="sm" variant="secondary" className="ml-auto" disabled={!off.length} loading={enable.isPending && (enable.variables?.length ?? 0) > 1}
            onClick={() => enable.mutate(off.map((e) => e.key))}>{t('enableAll', { n: off.length })}</Button>
        </div>
        {q.isLoading && <Skeleton className="h-48 w-full" />}
        <ul className="max-h-[56vh] divide-y divide-border overflow-auto rounded-lg border border-border">
          {shown.map((e) => (
            <li key={e.key} className="flex items-start gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-ui font-medium">{e.name}</span>
                  <Badge variant="outline">{e.jurisdiction}</Badge>
                </div>
                <p className="mt-0.5 text-xs text-fg-muted">{e.regulator}. {e.description}</p>
              </div>
              <Switch checked={e.enabled} aria-label={t('toggle', { name: e.name })}
                onCheckedChange={(v) => (v ? enable.mutate([e.key]) : disable.mutate(e.key))} />
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

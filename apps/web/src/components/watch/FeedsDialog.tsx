'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { WatchFeedDTO, WatchFeedKind } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Field, Input, Select, Switch } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errMsg, timeAgo } from './shared';
import { CatalogueDialog } from './CatalogueDialog'; // Phase 8 - H

const KIND_LABEL: Record<WatchFeedKind, string> = { rss: 'RSS', atom: 'Atom', federal_register: 'Federal Register JSON', json: 'JSON Feed' };

/** Admin-only feed management: built-in feeds are read-only; workspace feeds can be added, paused, refreshed and removed. */
export function FeedsDialog({ open, onOpenChange, feeds }: { open: boolean; onOpenChange: (o: boolean) => void; feeds: WatchFeedDTO[] }) {
  const t = useTranslations('watchL.feeds');
  const tsh = useTranslations('watchL.shared');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<WatchFeedKind>('rss');
  const [jurisdiction, setJurisdiction] = useState('');
  const [catalogueOpen, setCatalogueOpen] = useState(false); // Phase 8 - H

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['watch'] });

  const add = useMutation({
    mutationFn: () => api.post<WatchFeedDTO>('/watch/feeds', { name: name.trim(), url: url.trim(), kind, jurisdiction: jurisdiction.trim() }),
    onSuccess: () => {
      invalidate();
      setName(''); setUrl(''); setJurisdiction(''); setKind('rss');
      toast.success(t('added'));
    },
    onError: (e) => toast.error(errMsg(e, t('addFailed'))),
  });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch<WatchFeedDTO>(`/watch/feeds/${id}`, { enabled }),
    onSuccess: invalidate,
    onError: (e) => toast.error(errMsg(e, t('updateFailed'))),
  });

  const refresh = useMutation({
    mutationFn: (id: string) => api.post(`/watch/feeds/${id}/refresh`),
    onSuccess: () => toast.success(t('refreshQueued')),
    onError: (e) => toast.error(errMsg(e, t('refreshFailed'))),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/watch/feeds/${id}`),
    onSuccess: () => { invalidate(); toast.success(t('removed')); },
    onError: (e) => toast.error(errMsg(e, t('removeFailed'))),
  });

  const validUrl = /^https:\/\/\S+$/i.test(url.trim());
  const canAdd = name.trim().length > 0 && validUrl;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')} className="max-w-[640px]">
        {/* Phase 8 - H: one-click catalogue of public feeds */}
        <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-3 py-2.5">
          <p className="text-ui text-fg-muted">{t('catalogueHint')}</p>
          <Button size="sm" variant="secondary" onClick={() => setCatalogueOpen(true)}>{t('browseCatalogue')}</Button>
        </div>
        <CatalogueDialog open={catalogueOpen} onOpenChange={setCatalogueOpen} />
        <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
          {feeds.map((f) => (
            <li key={f.id} className="flex items-start gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-ui font-medium">{f.name}</span>
                  {f.system ? <Badge variant="outline">{t('builtIn')}</Badge> : <Badge variant="dot" tone="accent">{t('workspace')}</Badge>}
                  {f.jurisdiction && <Badge variant="outline">{f.jurisdiction}</Badge>}
                  <Badge variant="outline">{KIND_LABEL[f.kind]}</Badge>
                </div>
                <p className={cn('mt-0.5 truncate text-xs', f.lastError ? 'text-negative' : 'text-fg-subtle')} title={f.lastError ?? f.url}>
                  {f.lastError
                    ? t('lastFailed', { error: f.lastError })
                    : t('itemsFetched', { count: f.itemCount, when: timeAgo(f.lastFetchedAt, tsh('never')) })}
                </p>
              </div>
              {!f.system && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    checked={f.enabled}
                    onCheckedChange={(v) => toggle.mutate({ id: f.id, enabled: v })}
                    aria-label={t('enableNamed', { name: f.name })}
                  />
                  <Button variant="ghost" size="icon" aria-label={t('refreshNamed', { name: f.name })} onClick={() => refresh.mutate(f.id)} disabled={!f.enabled}>
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t('removeNamed', { name: f.name })}
                    onClick={() => { if (window.confirm(t('confirmRemove', { name: f.name }))) remove.mutate(f.id); }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>

        <form
          className="mt-5 flex flex-col gap-3 border-t border-border pt-4"
          onSubmit={(e) => { e.preventDefault(); if (canAdd && !add.isPending) add.mutate(); }}
        >
          <h3 className="text-ui font-medium">{t('addFeed')}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('name')} htmlFor="watch-feed-name">
              <Input id="watch-feed-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} maxLength={120} />
            </Field>
            <Field label={t('jurisdiction')} htmlFor="watch-feed-jur">
              <Input id="watch-feed-jur" value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} placeholder={t('jurisdictionPlaceholder')} maxLength={60} />
            </Field>
          </div>
          <Field label={t('feedUrl')} htmlFor="watch-feed-url" hint={url && !validUrl ? t('useHttps') : t('mustBeHttps')}>
            <Input id="watch-feed-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.gov/news.rss" />
          </Field>
          <Field label={t('format')} htmlFor="watch-feed-kind">
            <Select id="watch-feed-kind" value={kind} onChange={(e) => setKind(e.target.value as WatchFeedKind)}>
              {(Object.keys(KIND_LABEL) as WatchFeedKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
          </Field>
          <div className="flex justify-end">
            <Button type="submit" variant="secondary" disabled={!canAdd} loading={add.isPending}>{t('addFeedButton')}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

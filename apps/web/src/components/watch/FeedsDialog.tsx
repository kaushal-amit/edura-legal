'use client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { WATCH_FEED_KINDS, type WatchFeedDTO, type WatchFeedKind } from '@edura/shared';
import { z } from 'zod';
import { Badge, Button, Dialog, DialogContent, Input, Select, Switch } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errMsg, timeAgo } from './shared';
import { CatalogueDialog } from './CatalogueDialog'; // Phase 8 - H
import { confirmAsync } from '@/components/common/confirm';

const KIND_LABEL: Record<WatchFeedKind, string> = { rss: 'RSS', atom: 'Atom', federal_register: 'Federal Register JSON', json: 'JSON Feed' };
const FEEDS_KEY = ['watch', 'feeds'];

// Mirrors CreateWatchFeedSchema (https only).
const feedSchema = z.object({
  name: z.string().trim().min(1).max(120),
  url: z.string().trim().min(1).max(2000).url().refine((u) => /^https:\/\/\S+$/i.test(u), { message: 'validation.url' }),
  kind: z.enum(WATCH_FEED_KINDS),
  jurisdiction: z.string().trim().max(60),
});
const feedDefaults: z.input<typeof feedSchema> = { name: '', url: '', kind: 'rss', jurisdiction: '' };

/** Admin-only feed management: built-in feeds are read-only; workspace feeds can be added, paused, refreshed and removed. */
export function FeedsDialog({ open, onOpenChange, feeds }: { open: boolean; onOpenChange: (o: boolean) => void; feeds: WatchFeedDTO[] }) {
  const t = useTranslations('watchL.feeds');
  const tsh = useTranslations('watchL.shared');
  const qc = useQueryClient();
  const form = useZodForm(feedSchema, { defaultValues: feedDefaults });
  const [catalogueOpen, setCatalogueOpen] = useState(false); // Phase 8 - H

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['watch'] });

  const add = useMutation({
    mutationFn: (body: z.output<typeof feedSchema>) => api.post<WatchFeedDTO>('/watch/feeds', body),
    onSuccess: () => {
      invalidate();
      form.reset(feedDefaults);
      toast.success(t('added'));
    },
    onError: (e) => form.setError('root', { message: errMsg(e, t('addFailed')) }),
  });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch<WatchFeedDTO>(`/watch/feeds/${id}`, { enabled }),
    // Optimistic: flip the switch at once, roll back if the server refuses.
    onMutate: async ({ id, enabled }) => {
      await qc.cancelQueries({ queryKey: FEEDS_KEY });
      const prev = qc.getQueryData<WatchFeedDTO[]>(FEEDS_KEY);
      qc.setQueryData<WatchFeedDTO[]>(FEEDS_KEY, (cur) => cur?.map((f) => (f.id === id ? { ...f, enabled } : f)));
      return { prev };
    },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(FEEDS_KEY, ctx.prev); toast.error(errMsg(e, t('updateFailed'))); },
    onSettled: invalidate,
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('title')} description={t('description')} className="max-w-[640px]">
        {/* Phase 8 - H: one-click catalogue of public feeds */}
        <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-3 py-2.5">
          <p className="text-ui text-fg-muted">{t('catalogueHint')}</p>
          <Button size="sm" variant="secondary" onClick={() => setCatalogueOpen(true)}>{t('browseCatalogue')}</Button>
        </div>
        {catalogueOpen && <CatalogueDialog open={catalogueOpen} onOpenChange={setCatalogueOpen} />}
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
                    onClick={() => { void confirmAsync(t('confirmRemove', { name: f.name })).then((ok) => { if (ok) remove.mutate(f.id); }); }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>

        <Form form={form} onSubmit={(v) => add.mutate(v)} className="mt-5 flex flex-col gap-3 border-t border-border pt-4">
          <h3 className="text-ui font-medium">{t('addFeed')}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField form={form} name="name" label={t('name')} required>
              {(f) => <Input {...f} placeholder={t('namePlaceholder')} maxLength={120} />}
            </FormField>
            <FormField form={form} name="jurisdiction" label={t('jurisdiction')}>
              {(f) => <Input {...f} placeholder={t('jurisdictionPlaceholder')} maxLength={60} />}
            </FormField>
          </div>
          <FormField form={form} name="url" label={t('feedUrl')} hint={t('mustBeHttps')} required>
            {(f) => <Input {...f} type="url" inputMode="url" autoComplete="off" placeholder="https://example.gov/news.rss" />}
          </FormField>
          <FormField form={form} name="kind" label={t('format')}>
            {(f) => (
              <Select {...f}>
                {WATCH_FEED_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
              </Select>
            )}
          </FormField>
          <FormRootError form={form} />
          <div className="flex justify-end">
            <SubmitButton form={form} variant="secondary" loading={add.isPending}>{t('addFeedButton')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

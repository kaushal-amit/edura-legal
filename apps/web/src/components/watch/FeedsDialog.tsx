'use client';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { WatchFeedDTO, WatchFeedKind } from '@edura/shared';
import { Badge, Button, Dialog, DialogContent, Field, Input, Select, Switch } from '@/components/ui';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { errMsg, timeAgo } from './shared';

const KIND_LABEL: Record<WatchFeedKind, string> = { rss: 'RSS', atom: 'Atom', federal_register: 'Federal Register JSON', json: 'JSON Feed' };

/** Admin-only feed management: built-in feeds are read-only; workspace feeds can be added, paused, refreshed and removed. */
export function FeedsDialog({ open, onOpenChange, feeds }: { open: boolean; onOpenChange: (o: boolean) => void; feeds: WatchFeedDTO[] }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<WatchFeedKind>('rss');
  const [jurisdiction, setJurisdiction] = useState('');

  const invalidate = () => void qc.invalidateQueries({ queryKey: ['watch'] });

  const add = useMutation({
    mutationFn: () => api.post<WatchFeedDTO>('/watch/feeds', { name: name.trim(), url: url.trim(), kind, jurisdiction: jurisdiction.trim() }),
    onSuccess: () => {
      invalidate();
      setName(''); setUrl(''); setJurisdiction(''); setKind('rss');
      toast.success('Feed added. It will be fetched within a few minutes.');
    },
    onError: (e) => toast.error(errMsg(e, 'Could not add the feed')),
  });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch<WatchFeedDTO>(`/watch/feeds/${id}`, { enabled }),
    onSuccess: invalidate,
    onError: (e) => toast.error(errMsg(e, 'Could not update the feed')),
  });

  const refresh = useMutation({
    mutationFn: (id: string) => api.post(`/watch/feeds/${id}/refresh`),
    onSuccess: () => toast.success('Refresh queued'),
    onError: (e) => toast.error(errMsg(e, 'Could not refresh the feed')),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/watch/feeds/${id}`),
    onSuccess: () => { invalidate(); toast.success('Feed removed'); },
    onError: (e) => toast.error(errMsg(e, 'Could not remove the feed')),
  });

  const validUrl = /^https:\/\/\S+$/i.test(url.trim());
  const canAdd = name.trim().length > 0 && validUrl;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Manage feeds" description="Feeds are fetched every 30 minutes. Failed fetches show the last error here and never stop other feeds." className="max-w-[640px]">
        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
          {feeds.map((f) => (
            <li key={f.id} className="flex items-start gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-[13px] font-medium">{f.name}</span>
                  {f.system ? <Badge>Built-in</Badge> : <Badge tone="accent">Workspace</Badge>}
                  {f.jurisdiction && <Badge>{f.jurisdiction}</Badge>}
                  <Badge>{KIND_LABEL[f.kind]}</Badge>
                </div>
                <p className={cn('mt-0.5 truncate text-[11.5px]', f.lastError ? 'text-negative' : 'text-fg-subtle')} title={f.lastError ?? f.url}>
                  {f.lastError
                    ? `Last fetch failed: ${f.lastError}`
                    : `${f.itemCount} ${f.itemCount === 1 ? 'item' : 'items'} · last fetched ${timeAgo(f.lastFetchedAt)}`}
                </p>
              </div>
              {!f.system && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <Switch
                    checked={f.enabled}
                    onCheckedChange={(v) => toggle.mutate({ id: f.id, enabled: v })}
                    aria-label={`Enable ${f.name}`}
                  />
                  <Button variant="ghost" size="icon" aria-label={`Refresh ${f.name}`} onClick={() => refresh.mutate(f.id)} disabled={!f.enabled}>
                    <RefreshCw className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${f.name}`}
                    onClick={() => { if (window.confirm(`Remove the feed "${f.name}"? Its items and matches are deleted.`)) remove.mutate(f.id); }}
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
          <h3 className="text-[13px] font-medium">Add a feed</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name" htmlFor="watch-feed-name">
              <Input id="watch-feed-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Regulator news" maxLength={120} />
            </Field>
            <Field label="Jurisdiction" htmlFor="watch-feed-jur">
              <Input id="watch-feed-jur" value={jurisdiction} onChange={(e) => setJurisdiction(e.target.value)} placeholder="US, EU, UK…" maxLength={60} />
            </Field>
          </div>
          <Field label="Feed URL" htmlFor="watch-feed-url" hint={url && !validUrl ? 'Use an https:// address.' : 'Must be https. Private and local addresses are refused.'}>
            <Input id="watch-feed-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.gov/news.rss" />
          </Field>
          <Field label="Format" htmlFor="watch-feed-kind">
            <Select id="watch-feed-kind" value={kind} onChange={(e) => setKind(e.target.value as WatchFeedKind)}>
              {(Object.keys(KIND_LABEL) as WatchFeedKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
          </Field>
          <div className="flex justify-end">
            <Button type="submit" disabled={!canAdd} loading={add.isPending}>Add feed</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

'use client';
// Phase 4 — Integrations: email inboxes (inbound webhook + outbound transport status). Owned by agent X.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Copy, KeyRound, Mail, Plus, Trash2 } from 'lucide-react';
import type { ChannelInboxDTO, ChannelInboxSecretDTO, ChannelInboxTarget, ChannelStatusDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Switch } from '@/components/ui';

const fmt = (iso: string | null, never: string) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : never);

export function copyText(text: string, what: string, failed: string) {
  navigator.clipboard?.writeText(text).then(() => toast.success(what), () => toast.error(failed));
}

export function EmailChannelCard() {
  const t = useTranslations('integrationsL.email');
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['channels', 'status'], queryFn: () => api.get<ChannelStatusDTO>('/channels/status') });
  const inboxes = useQuery({ queryKey: ['channels', 'inboxes'], queryFn: () => api.get<ChannelInboxDTO[]>('/channels/inboxes') });
  const [creating, setCreating] = useState(false);
  const [target, setTarget] = useState<ChannelInboxTarget>('intake');
  const [address, setAddress] = useState('');
  const [secret, setSecret] = useState<ChannelInboxSecretDTO | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['channels'] });

  const create = useMutation({
    mutationFn: () => api.post<ChannelInboxSecretDTO>('/channels/inboxes', { target, address: address.trim() || null }),
    onSuccess: (r) => { setCreating(false); setAddress(''); setSecret(r); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rotate = useMutation({
    mutationFn: (id: string) => api.post<ChannelInboxSecretDTO>(`/channels/inboxes/${id}/rotate`),
    onSuccess: (r) => { setSecret(r); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const update = useMutation({
    mutationFn: (a: { id: string; patch: Partial<Pick<ChannelInboxDTO, 'enabled' | 'notify'>> }) => api.patch<ChannelInboxDTO>(`/channels/inboxes/${a.id}`, a.patch),
    onSuccess: () => refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/channels/inboxes/${id}`),
    onSuccess: () => { toast.success(t('inboxRemoved')); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Mail className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="text-sm font-semibold">{t('title')}</h3>
            {status.data && (
              <Badge variant="dot" tone={status.data.emailTransport === 'log' ? 'neutral' : status.data.emailTransportConfigured ? 'positive' : 'caution'}>
                {t('outbound', { value: status.data.emailTransport === 'log' ? t('logOnly') : status.data.emailTransportConfigured ? status.data.emailTransport : t('notConfiguredTransport', { transport: status.data.emailTransport }) })}
              </Badge>
            )}
          </div>
          <p className="mt-1 max-w-2xl text-ui leading-relaxed text-fg-muted">
            {t('description')}
          </p>
        </div>
        <Button size="sm" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> {t('addInbox')}</Button>
      </div>

      {inboxes.isLoading && <div className="p-4"><Skeleton className="h-16 rounded-md" /></div>}
      {inboxes.isError && <p className="p-4 text-sm text-negative">{errorMessage(inboxes.error)}</p>}
      {inboxes.data?.length === 0 && (
        <EmptyState compact icon={<Mail className="h-7 w-7" />} title={t('emptyTitle')} description={t('emptyDescription')} />
      )}
      <ul className="divide-y divide-border">
        {inboxes.data?.map((ib) => (
          <li key={ib.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{ib.target === 'intake' ? t('targetIntake') : t('targetMatters')}</span>
                <Badge variant="dot" tone={ib.enabled ? 'positive' : 'neutral'}>{ib.enabled ? t('enabled') : t('disabled')}</Badge>
              </div>
              <p className="mt-0.5 truncate text-xs text-fg-muted">{ib.address ?? t('noReplyTo')} · {t('received', { count: ib.inboundCount })} · {t('lastInbound', { when: fmt(ib.lastInboundAt, t('never')) })}</p>
              <button type="button" onClick={() => copyText(ib.webhookUrl, t('webhookCopied'), t('copyFailed'))} className="mt-1 inline-flex max-w-full items-center gap-1 truncate rounded text-left font-mono text-2xs text-fg-muted hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                <Copy className="h-3 w-3 shrink-0" aria-hidden /> <span className="truncate">{ib.webhookUrl}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs text-fg-muted">
                <Switch checked={ib.notify} onCheckedChange={(v) => update.mutate({ id: ib.id, patch: { notify: v } })} aria-label={t('sendEmails')} />
                {ib.target === 'intake' ? t('emailRequesters') : t('emailTaskNotifications')}
              </label>
              <label className="flex items-center gap-2 text-xs text-fg-muted">
                <Switch checked={ib.enabled} onCheckedChange={(v) => update.mutate({ id: ib.id, patch: { enabled: v } })} aria-label={t('enableInbox')} /> {t('on')}
              </label>
              <Button size="sm" variant="secondary" onClick={() => rotate.mutate(ib.id)} loading={rotate.isPending && rotate.variables === ib.id}><KeyRound className="h-3.5 w-3.5" /> {t('newSecret')}</Button>
              <Button size="icon" variant="ghost" aria-label={t('removeInbox')} onClick={() => { if (confirm(t('removeConfirm'))) remove.mutate(ib.id); }}><Trash2 className="h-4 w-4" /></Button>
            </div>
          </li>
        ))}
      </ul>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent title={t('addTitle')} description={t('addDescription')}>
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
            <Field label={t('usedFor')} htmlFor="inbox-target">
              <Select id="inbox-target" value={target} onChange={(e) => setTarget(e.target.value as ChannelInboxTarget)}>
                <option value="intake">{t('optionIntake')}</option>
                <option value="matters">{t('optionMatters')}</option>
              </Select>
            </Field>
            <Field label={t('inboundAddress')} htmlFor="inbox-address" hint={t('inboundAddressHint')}>
              <Input id="inbox-address" type="email" placeholder="legal@inbound.example.com" value={address} onChange={(e) => setAddress(e.target.value)} />
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setCreating(false)}>{t('cancel')}</Button>
              <Button type="submit" loading={create.isPending}>{t('createInbox')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!secret} onOpenChange={(o) => { if (!o) setSecret(null); }}>
        <DialogContent title={t('secretTitle')} description={t('secretDescription')}>
          {secret && (
            <div className="flex flex-col gap-3">
              <Field label={t('urlWithAuth')} htmlFor="wh-auth">
                <div className="flex gap-2">
                  <Input id="wh-auth" readOnly value={secret.webhookUrlWithAuth} className="font-mono text-xs" />
                  <Button type="button" variant="secondary" onClick={() => copyText(secret.webhookUrlWithAuth, t('urlCopied'), t('copyFailed'))} aria-label={t('copyUrl')}><Copy className="h-4 w-4" /></Button>
                </div>
              </Field>
              <Field label={t('secretLabel')} htmlFor="wh-secret">
                <div className="flex gap-2">
                  <Input id="wh-secret" readOnly value={secret.secret} className="font-mono text-xs" />
                  <Button type="button" variant="secondary" onClick={() => copyText(secret.secret, t('secretCopied'), t('copyFailed'))} aria-label={t('copySecret')}><Copy className="h-4 w-4" /></Button>
                </div>
              </Field>
              <div className="flex justify-end"><Button onClick={() => setSecret(null)}>{t('done')}</Button></div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

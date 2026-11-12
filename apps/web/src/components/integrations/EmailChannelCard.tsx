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
import { z } from 'zod';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { confirmAsync } from '@/components/common/confirm';

const fmt = (iso: string | null, never: string) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : never);

export function copyText(text: string, what: string, failed: string) {
  navigator.clipboard?.writeText(text).then(() => toast.success(what), () => toast.error(failed));
}

const inboxSchema = z.object({ target: z.enum(['intake', 'matters']), address: z.string().trim().refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), { message: 'validation.email' }) });

function AddInboxDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (r: ChannelInboxSecretDTO) => void }) {
  const t = useTranslations('integrationsL.email');
  const form = useZodForm(inboxSchema, { defaultValues: { target: 'intake' as ChannelInboxTarget, address: '' } });
  const create = useMutation({
    mutationFn: (v: z.output<typeof inboxSchema>) => api.post<ChannelInboxSecretDTO>('/channels/inboxes', { target: v.target, address: v.address || null }),
    onSuccess: onCreated,
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={t('addTitle')} description={t('addDescription')} className="w-[min(480px,calc(100vw-32px))]">
        <Form form={form} className="flex flex-col gap-4" onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)}>
          <FormField form={form} name="target" label={t('usedFor')}>
            {(f) => (
              <Select {...f}>
                <option value="intake">{t('optionIntake')}</option>
                <option value="matters">{t('optionMatters')}</option>
              </Select>
            )}
          </FormField>
          <FormField form={form} name="address" label={t('inboundAddress')} hint={t('inboundAddressHint')}>
            {(f) => <Input type="email" inputMode="email" placeholder="legal@inbound.example.com" {...f} />}
          </FormField>
          <FormRootError form={form} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{t('cancel')}</Button>
            <SubmitButton form={form}>{t('createInbox')}</SubmitButton>
          </div>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export function EmailChannelCard() {
  const t = useTranslations('integrationsL.email');
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['channels', 'status'], queryFn: () => api.get<ChannelStatusDTO>('/channels/status') });
  const inboxes = useQuery({ queryKey: ['channels', 'inboxes'], queryFn: () => api.get<ChannelInboxDTO[]>('/channels/inboxes') });
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<ChannelInboxSecretDTO | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['channels'] });

  const rotate = useMutation({
    mutationFn: (id: string) => api.post<ChannelInboxSecretDTO>(`/channels/inboxes/${id}/rotate`),
    onSuccess: (r) => { setSecret(r); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  // Switches flip at once and roll back if the save fails.
  const update = useMutation({
    mutationFn: (a: { id: string; patch: Partial<Pick<ChannelInboxDTO, 'enabled' | 'notify'>> }) => api.patch<ChannelInboxDTO>(`/channels/inboxes/${a.id}`, a.patch),
    onMutate: async (a) => {
      await qc.cancelQueries({ queryKey: ['channels', 'inboxes'] });
      const prev = qc.getQueryData<ChannelInboxDTO[]>(['channels', 'inboxes']);
      if (prev) qc.setQueryData<ChannelInboxDTO[]>(['channels', 'inboxes'], prev.map((ib) => (ib.id === a.id ? { ...ib, ...a.patch } : ib)));
      return { prev };
    },
    onError: (e, _a, ctx) => { if (ctx?.prev) qc.setQueryData(['channels', 'inboxes'], ctx.prev); toast.error(errorMessage(e)); },
    onSettled: () => refresh(),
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
              <Button size="icon" variant="ghost" aria-label={t('removeInbox')} onClick={() => { void confirmAsync(t('removeConfirm')).then((ok) => { if (ok) remove.mutate(ib.id); }); }}><Trash2 className="h-4 w-4" /></Button>
            </div>
          </li>
        ))}
      </ul>

      {creating && <AddInboxDialog onClose={() => setCreating(false)} onCreated={(r) => { setCreating(false); setSecret(r); refresh(); }} />}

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

'use client';
// Phase 6 — Settings → Webhooks (agent P): endpoints, test send, delivery log with replay, secret rotation.
import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Plus, RefreshCw, RotateCcw, Send, Trash2, Webhook } from 'lucide-react';
import {
  CreateWebhookEndpointSchema, DOMAIN_EVENT_TYPES,
  type CreateWebhookEndpointInput, type WebhookDeliveryDTO, type WebhookDeliveryPageDTO, type WebhookEndpointDTO,
  type WebhookSecretDTO, type WebhookTestResultDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { CodeBlock, SecretOnceDialog, fmtDateTime, fmtRelative } from '@/components/developer/shared';
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { SettingsSection, StatusDot, DialogFooter } from '@/components/ui';

const KEY = ['webhooks'];
const ENDPOINT_TONE = { active: 'positive', failing: 'negative', disabled: 'neutral' } as const;
const DELIVERY_TONE = { pending: 'neutral', delivered: 'positive', failed: 'caution', dead: 'negative' } as const;
const EVENT_HELP: Record<string, string> = {
  'file.ready': 'fileReady',
  'contract.review_completed': 'contractReviewCompleted',
  'intake.request_created': 'intakeRequestCreated',
  'intake.request_resolved': 'intakeRequestResolved',
  'agent.run_completed': 'agentRunCompleted',
  'research.run_completed': 'researchRunCompleted',
  'chronology.ready': 'chronologyReady',
  'document.updated': 'documentUpdated',
};

const VERIFY_SNIPPET = `import { verifyWebhook } from '@edura/sdk';

// Use the raw body exactly as received.
app.post('/edura-webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const event = await verifyWebhook(req.body, req.headers, process.env.EDURA_WEBHOOK_SECRET);
    // event.id is stable across retries: use it to de-duplicate.
    res.sendStatus(204);
  } catch {
    res.sendStatus(400);
  }
});`;

function EventPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const tw = useTranslations('settingsL.webhooks');
  const all = value.includes('*');
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="sr-only">{tw('events')}</legend>
      <label className="flex cursor-pointer items-center gap-2 text-ui">
        <Checkbox checked={all} onCheckedChange={(v) => onChange(v === true ? ['*'] : [])} aria-label={tw('allEvents')} />{tw('allEventsNew')}
      </label>
      {!all && (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {DOMAIN_EVENT_TYPES.map((t) => (
            <label key={t} className="flex cursor-pointer items-start gap-2 rounded-md border border-border px-2.5 py-1.5 hover:bg-surface-2">
              <Checkbox className="mt-0.5" checked={value.includes(t)} aria-label={t}
                onCheckedChange={(v) => onChange(v === true ? [...new Set([...value, t])] : value.filter((x) => x !== t))} />
              <span><span className="block font-mono text-xs">{t}</span><span className="block text-2xs text-fg-muted">{EVENT_HELP[t] ? tw(`eventHelp.${EVENT_HELP[t]}`) : undefined}</span></span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

function NewEndpointForm({ onCreated }: { onCreated: (r: WebhookSecretDTO) => void }) {
  const tw = useTranslations('settingsL.webhooks');
  const qc = useQueryClient();
  const form = useZodForm(CreateWebhookEndpointSchema, { defaultValues: { url: '', description: '', events: ['*'] as CreateWebhookEndpointInput['events'], enabled: true } });
  const create = useMutation({
    mutationFn: (v: CreateWebhookEndpointInput) => api.post<WebhookSecretDTO>('/webhooks', v),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: KEY }); onCreated(r); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Form form={form} onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)} className="flex flex-col gap-4">
      <FormField form={form} name="url" label={tw('endpointUrl')} hint={tw('endpointUrlHint')} required>
        {(f) => <Input type="url" inputMode="url" autoFocus placeholder="https://hooks.firm.example/edura" {...f} />}
      </FormField>
      <FormField form={form} name="description" label={tw('descriptionLabel')}>
        {(f) => <Input maxLength={500} placeholder={tw('descriptionPlaceholder')} {...f} />}
      </FormField>
      <FormField form={form} name="events" label={tw('events')}
        render={({ value, setValue }) => <EventPicker value={value ?? []} onChange={(events) => setValue(events as CreateWebhookEndpointInput['events'])} />} />
      <FormRootError form={form} />
      <div className="flex justify-end"><SubmitButton form={form}>{tw('addEndpoint')}</SubmitButton></div>
    </Form>
  );
}

function DeliveryDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const tw = useTranslations('settingsL.webhooks');
  const qc = useQueryClient();
  const d = useQuery({ queryKey: [...KEY, 'delivery', id], queryFn: () => api.get<WebhookDeliveryDTO>(`/webhooks/deliveries/${id}`) });
  const replay = useMutation({
    mutationFn: () => api.post<WebhookDeliveryDTO>(`/webhooks/deliveries/${id}/replay`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: KEY }); toast.success(tw('replayQueued')); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title={tw('delivery')} description={d.data ? `${d.data.type} · ${tw('attemptN', { n: d.data.attempt })}` : undefined} className="w-[min(720px,calc(100vw-32px))]">
        {!d.data ? <Skeleton className="h-40" /> : (
          <div className="flex flex-col gap-3 text-ui">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span className="inline-flex items-center gap-1.5">{tw('status')} <StatusDot tone={DELIVERY_TONE[d.data.status]} label={tw(`deliveryStatus.${d.data.status}`)} /></span>
              <span>{tw('response')} <b className="font-medium">{d.data.responseStatus ?? '—'}</b></span>
              <span>{tw('createdAt', { date: fmtDateTime(d.data.createdAt) })}</span>
              {d.data.nextAttemptAt && <span>{tw('nextAttempt', { date: fmtDateTime(d.data.nextAttemptAt) })}</span>}
            </div>
            {d.data.error && <p className="text-negative">{d.data.error}</p>}
            <div><div className="mb-1 text-xs font-medium text-fg-muted">{tw('payload')}</div><CodeBlock code={JSON.stringify(d.data.payload, null, 2)} /></div>
            {d.data.responseBody && <div><div className="mb-1 text-xs font-medium text-fg-muted">{tw('responseBody')}</div><pre className="max-h-40 overflow-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-xs">{d.data.responseBody}</pre></div>}
            <DialogFooter>
              {d.data.status !== 'pending' && <Button variant="secondary" loading={replay.isPending} onClick={() => replay.mutate()}><RotateCcw className="h-3.5 w-3.5" />{tw('replay')}</Button>}
              <Button onClick={onClose}>{tw('close')}</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EndpointDetail({ endpoint, onBack }: { endpoint: WebhookEndpointDTO; onBack: () => void }) {
  const tw = useTranslations('settingsL.webhooks');
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [openDelivery, setOpenDelivery] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editEvents, setEditEvents] = useState<string[] | null>(null);
  const deliveries = useInfiniteQuery({
    queryKey: [...KEY, endpoint.id, 'deliveries', status],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api.get<WebhookDeliveryPageDTO>(`/webhooks/${endpoint.id}/deliveries?limit=25${status ? `&status=${status}` : ''}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 15_000,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const test = useMutation({
    mutationFn: () => api.post<WebhookTestResultDTO>(`/webhooks/${endpoint.id}/test`),
    onSuccess: (r) => { refresh(); if (r.ok) toast.success(tw('delivered', { status: r.status ?? 0, ms: r.durationMs ?? 0 })); else toast.error(tw('testFailed', { error: r.error ?? '' })); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const update = useMutation({
    mutationFn: (patch: Partial<WebhookEndpointDTO>) => api.patch<WebhookEndpointDTO>(`/webhooks/${endpoint.id}`, patch),
    onSuccess: () => { refresh(); setEditEvents(null); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rotate = useMutation({
    mutationFn: () => api.post<WebhookSecretDTO>(`/webhooks/${endpoint.id}/rotate-secret`),
    onSuccess: (r) => { refresh(); setSecret(r.secret); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/webhooks/${endpoint.id}`),
    onSuccess: () => { refresh(); toast.success(tw('endpointDeleted')); onBack(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const items = deliveries.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <button type="button" onClick={onBack} className="inline-flex w-fit items-center gap-1 text-ui text-fg-muted hover:text-fg"><ArrowLeft className="h-3.5 w-3.5" />{tw('allEndpoints')}</button>
      <Card className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="break-all font-mono text-ui">{endpoint.url}</div>
            {endpoint.description && <div className="mt-0.5 text-xs text-fg-muted">{endpoint.description}</div>}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <StatusDot tone={ENDPOINT_TONE[endpoint.status]} label={tw(`endpointStatus.${endpoint.status}`)} />
              {endpoint.failureCount > 0 && <span className="text-xs text-fg-muted">{tw('consecutiveFailures', { count: endpoint.failureCount })}</span>}
              {endpoint.rotating && <Badge variant="dot" tone="caution">{tw('previousSecret')}</Badge>}
            </div>
          </div>
          <label className="flex items-center gap-2 text-ui">
            <Switch checked={endpoint.enabled} onCheckedChange={(v) => update.mutate({ enabled: v })} aria-label={tw('enabled')} />{tw('enabled')}
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => test.mutate()} loading={test.isPending}><Send className="h-3.5 w-3.5" />{tw('sendTest')}</Button>
          <Button size="sm" variant="secondary" onClick={() => rotate.mutate()} loading={rotate.isPending}><RefreshCw className="h-3.5 w-3.5" />{tw('rotateSecret')}</Button>
          <Button size="sm" variant="secondary" onClick={() => setEditEvents(endpoint.events)}>{tw('editEvents')}</Button>
          <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)}><Trash2 className="h-3.5 w-3.5" />{tw('delete')}</Button>
        </div>
        <div className="mt-3 text-xs text-fg-muted">{tw('eventsLine', { events: endpoint.events.includes('*') ? tw('all') : endpoint.events.join(', ') })}</div>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{tw('deliveryLog')}</h3>
        <Select aria-label={tw('filterStatus')} value={status} onChange={(e) => setStatus(e.target.value)} className="w-40">
          <option value="">{tw('allStatuses')}</option><option value="pending">{tw('statusPending')}</option><option value="delivered">{tw('statusDelivered')}</option><option value="failed">{tw('statusFailed')}</option><option value="dead">{tw('statusDead')}</option>
        </Select>
      </div>
      {deliveries.isLoading ? <Skeleton className="h-32" /> : !items.length ? (
        <Card className="p-6 text-center text-ui text-fg-muted">{tw('noDeliveries')}</Card>
      ) : (
        <TableContainer>
          <Table className="min-w-[640px]">
            <TableHeader><TableRow><TableHead>{tw('colEvent')}</TableHead><TableHead>{tw('status')}</TableHead><TableHead>{tw('response')}</TableHead><TableHead>{tw('colAttempts')}</TableHead><TableHead>{tw('colWhen')}</TableHead></TableRow></TableHeader>
            <TableBody>
              {items.map((d) => (
                <TableRow key={d.id} interactive onClick={() => setOpenDelivery(d.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setOpenDelivery(d.id); }}>
                  <TableCell><span className="font-mono text-xs">{d.type}</span></TableCell>
                  <TableCell><StatusDot tone={DELIVERY_TONE[d.status]} label={tw(`deliveryStatus.${d.status}`)} />{d.error && <div className="mt-0.5 max-w-[260px] truncate text-2xs text-fg-subtle" title={d.error}>{d.error}</div>}</TableCell>
                  <TableCell>{d.responseStatus ?? '—'}</TableCell>
                  <TableCell>{d.attempt}{d.nextAttemptAt && <div className="text-2xs text-fg-subtle">{tw('nextRelative', { when: fmtRelative(d.nextAttemptAt).replace(' ago', '') })}</div>}</TableCell>
                  <TableCell>{fmtRelative(d.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {deliveries.hasNextPage && <div className="flex justify-center"><Button variant="secondary" size="sm" loading={deliveries.isFetchingNextPage} onClick={() => deliveries.fetchNextPage()}>{tw('loadMore')}</Button></div>}

      {openDelivery && <DeliveryDetail id={openDelivery} onClose={() => setOpenDelivery(null)} />}
      {secret && <SecretOnceDialog open title={tw('newSecretTitle')} secret={secret} onClose={() => setSecret(null)} hint={tw('newSecretHint')} />}
      <Dialog open={!!editEvents} onOpenChange={(o) => { if (!o) setEditEvents(null); }}>
        {editEvents && (
          <DialogContent title={tw('events')} className="w-[min(640px,calc(100vw-32px))]">
            <EventPicker value={editEvents} onChange={setEditEvents} />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setEditEvents(null)}>{tw('cancel')}</Button>
              <Button disabled={!editEvents.length} loading={update.isPending} onClick={() => update.mutate({ events: editEvents })}>{tw('save')}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        {confirmDelete && (
          <DialogContent title={tw('deleteEndpointTitle')} description={tw('deleteEndpointDescription')}>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setConfirmDelete(false)}>{tw('cancel')}</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>{tw('deleteEndpoint')}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

export function WebhooksSection() {
  const tw = useTranslations('settingsL.webhooks');
  const endpoints = useQuery({ queryKey: KEY, queryFn: () => api.get<WebhookEndpointDTO[]>('/webhooks'), refetchInterval: 30_000 });
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<WebhookSecretDTO | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const rows = endpoints.data ?? [];
  const current = rows.find((e) => e.id === selected);

  return (
    <SettingsSection
        title={tw('title')}
        description={tw('description')}
        actions={!current && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{tw('addEndpoint')}</Button>}>
      {current ? <EndpointDetail endpoint={current} onBack={() => setSelected(null)} /> : (
        <div className="flex flex-col gap-4">
          {endpoints.isLoading ? <div className="flex flex-col gap-2">{Array.from({ length: 2 }, (_, i) => <Skeleton key={i} className="h-14" />)}</div> : !rows.length ? (
            <Card><EmptyState compact icon={<Webhook className="h-6 w-6" />} title={tw('noEndpointsTitle')} description={tw('noEndpointsDescription')} /></Card>
          ) : (
            <Card className="divide-y divide-border">
              {rows.map((e) => (
                <button key={e.id} type="button" onClick={() => setSelected(e.id)} className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-ui">{e.url}</div>
                    <div className="truncate text-xs text-fg-muted">{e.description || (e.events.includes('*') ? tw('allEventsShort') : e.events.join(', '))}</div>
                  </div>
                  <span className="text-xs text-fg-subtle">{tw('lastDelivery', { when: fmtRelative(e.lastDeliveryAt).toLowerCase() })}</span>
                  <StatusDot tone={ENDPOINT_TONE[e.status]} label={tw(`endpointStatus.${e.status}`)} />
                </button>
              ))}
            </Card>
          )}
          <Card className="p-4">
            <div className="mb-2 text-ui font-medium">{tw('verifying')}</div>
            <p className="mb-2 text-xs text-fg-muted">{tw.rich('signature', { code: (chunks) => <code className="rounded bg-surface-2 px-1">{chunks}</code> })}</p>
            <CodeBlock code={VERIFY_SNIPPET} />
          </Card>
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        {open && <DialogContent title={tw('addTitle')} className="w-[min(640px,calc(100vw-32px))]"><NewEndpointForm onCreated={(r) => { setOpen(false); setCreated(r); setSelected(r.endpoint.id); }} /></DialogContent>}
      </Dialog>
      {created && <SecretOnceDialog open title={tw('secretTitle')} secret={created.secret} onClose={() => setCreated(null)} hint={tw('secretHint')} />}
    </SettingsSection>
  );
}

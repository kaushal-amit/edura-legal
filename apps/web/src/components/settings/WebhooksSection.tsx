'use client';
// Phase 6 — Settings → Webhooks (agent P): endpoints, test send, delivery log with replay, secret rotation.
import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Plus, RefreshCw, RotateCcw, Send, Trash2, Webhook } from 'lucide-react';
import {
  DOMAIN_EVENT_TYPES,
  type CreateWebhookEndpointInput, type WebhookDeliveryDTO, type WebhookDeliveryPageDTO, type WebhookEndpointDTO,
  type WebhookSecretDTO, type WebhookTestResultDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { CodeBlock, SecretOnceDialog, fmtDateTime, fmtRelative, td, th } from '@/components/developer/shared';
import { SectionHeading } from './ProfileMemory';

const KEY = ['webhooks'];
const ENDPOINT_TONE = { active: 'positive', failing: 'negative', disabled: 'neutral' } as const;
const DELIVERY_TONE = { pending: 'neutral', delivered: 'positive', failed: 'caution', dead: 'negative' } as const;
const EVENT_HELP: Record<string, string> = {
  'file.ready': 'A file finished processing',
  'contract.review_completed': 'A contract playbook review finished',
  'intake.request_created': 'A new intake request arrived',
  'intake.request_resolved': 'An intake request was resolved',
  'agent.run_completed': 'An agent run finished',
  'research.run_completed': 'A research report is ready',
  'chronology.ready': 'A chronology finished extracting',
  'document.updated': 'A collaborative document changed',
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
  const all = value.includes('*');
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-xs font-medium text-fg-muted">Events</legend>
      <label className="flex cursor-pointer items-center gap-2 text-[13px]">
        <Checkbox checked={all} onCheckedChange={(v) => onChange(v === true ? ['*'] : [])} aria-label="All events" />All events, including new types
      </label>
      {!all && (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {DOMAIN_EVENT_TYPES.map((t) => (
            <label key={t} className="flex cursor-pointer items-start gap-2 rounded-md border border-border px-2.5 py-1.5 hover:bg-surface-2">
              <Checkbox className="mt-0.5" checked={value.includes(t)} aria-label={t}
                onCheckedChange={(v) => onChange(v === true ? [...new Set([...value, t])] : value.filter((x) => x !== t))} />
              <span><span className="block font-mono text-[12px]">{t}</span><span className="block text-[11.5px] text-fg-muted">{EVENT_HELP[t]}</span></span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

function NewEndpointForm({ onCreated }: { onCreated: (r: WebhookSecretDTO) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<CreateWebhookEndpointInput>({ url: '', description: '', events: ['*'], enabled: true });
  const create = useMutation({
    mutationFn: () => api.post<WebhookSecretDTO>('/webhooks', f),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: KEY }); onCreated(r); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <Field label="Endpoint URL" htmlFor="wh-url" hint="HTTPS, publicly reachable. Private and internal addresses are refused.">
        <Input id="wh-url" type="url" autoFocus placeholder="https://hooks.firm.example/edura" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
      </Field>
      <Field label="Description" htmlFor="wh-desc"><Input id="wh-desc" maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="Matter management sync" /></Field>
      <EventPicker value={f.events} onChange={(events) => setF({ ...f, events: events as CreateWebhookEndpointInput['events'] })} />
      <div className="flex justify-end"><Button type="submit" loading={create.isPending} disabled={!f.url.trim() || !f.events.length}>Add endpoint</Button></div>
    </form>
  );
}

function DeliveryDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const d = useQuery({ queryKey: [...KEY, 'delivery', id], queryFn: () => api.get<WebhookDeliveryDTO>(`/webhooks/deliveries/${id}`) });
  const replay = useMutation({
    mutationFn: () => api.post<WebhookDeliveryDTO>(`/webhooks/deliveries/${id}/replay`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: KEY }); toast.success('Replay queued'); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent title="Delivery" description={d.data ? `${d.data.type} · attempt ${d.data.attempt}` : undefined} className="w-[min(720px,calc(100vw-32px))]">
        {!d.data ? <Skeleton className="h-40" /> : (
          <div className="flex flex-col gap-3 text-[13px]">
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>Status <Badge tone={DELIVERY_TONE[d.data.status]}>{d.data.status}</Badge></span>
              <span>Response <b className="font-medium">{d.data.responseStatus ?? '—'}</b></span>
              <span>Created {fmtDateTime(d.data.createdAt)}</span>
              {d.data.nextAttemptAt && <span>Next attempt {fmtDateTime(d.data.nextAttemptAt)}</span>}
            </div>
            {d.data.error && <p className="text-negative">{d.data.error}</p>}
            <div><div className="mb-1 text-xs font-medium text-fg-muted">Payload</div><CodeBlock code={JSON.stringify(d.data.payload, null, 2)} /></div>
            {d.data.responseBody && <div><div className="mb-1 text-xs font-medium text-fg-muted">Response body (first 2 KB)</div><pre className="max-h-40 overflow-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-[12px]">{d.data.responseBody}</pre></div>}
            <div className="flex justify-end gap-2">
              {d.data.status !== 'pending' && <Button variant="secondary" loading={replay.isPending} onClick={() => replay.mutate()}><RotateCcw className="h-3.5 w-3.5" />Replay</Button>}
              <Button onClick={onClose}>Close</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EndpointDetail({ endpoint, onBack }: { endpoint: WebhookEndpointDTO; onBack: () => void }) {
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
    onSuccess: (r) => { refresh(); if (r.ok) toast.success(`Delivered (HTTP ${r.status}, ${r.durationMs} ms)`); else toast.error(`Test failed: ${r.error}`); },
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
    onSuccess: () => { refresh(); toast.success('Endpoint deleted'); onBack(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const items = deliveries.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <button type="button" onClick={onBack} className="inline-flex w-fit items-center gap-1 text-[13px] text-fg-muted hover:text-fg"><ArrowLeft className="h-3.5 w-3.5" />All endpoints</button>
      <Card className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="break-all font-mono text-[13px]">{endpoint.url}</div>
            {endpoint.description && <div className="mt-0.5 text-[12.5px] text-fg-muted">{endpoint.description}</div>}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Badge tone={ENDPOINT_TONE[endpoint.status]}>{endpoint.status}</Badge>
              {endpoint.failureCount > 0 && <span className="text-[12px] text-fg-muted">{endpoint.failureCount} consecutive failures</span>}
              {endpoint.rotating && <Badge tone="caution">previous secret valid for 24 h</Badge>}
            </div>
          </div>
          <label className="flex items-center gap-2 text-[13px]">
            <Switch checked={endpoint.enabled} onCheckedChange={(v) => update.mutate({ enabled: v })} aria-label="Enabled" />Enabled
          </label>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => test.mutate()} loading={test.isPending}><Send className="h-3.5 w-3.5" />Send test event</Button>
          <Button size="sm" variant="secondary" onClick={() => rotate.mutate()} loading={rotate.isPending}><RefreshCw className="h-3.5 w-3.5" />Rotate secret</Button>
          <Button size="sm" variant="secondary" onClick={() => setEditEvents(endpoint.events)}>Edit events</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}><Trash2 className="h-3.5 w-3.5" />Delete</Button>
        </div>
        <div className="mt-3 text-[12px] text-fg-muted">Events: {endpoint.events.includes('*') ? 'all' : endpoint.events.join(', ')}</div>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-[15px]">Delivery log</h3>
        <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-40">
          <option value="">All statuses</option><option value="pending">Pending</option><option value="delivered">Delivered</option><option value="failed">Failed (retrying)</option><option value="dead">Dead</option>
        </Select>
      </div>
      {deliveries.isLoading ? <Skeleton className="h-32" /> : !items.length ? (
        <Card className="p-6 text-center text-[13px] text-fg-muted">No deliveries yet. Send a test event to check the endpoint.</Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <thead className="border-b border-border"><tr><th className={th}>Event</th><th className={th}>Status</th><th className={th}>Response</th><th className={th}>Attempts</th><th className={th}>When</th></tr></thead>
            <tbody className="divide-y divide-border">
              {items.map((d) => (
                <tr key={d.id} className="cursor-pointer hover:bg-surface-2" onClick={() => setOpenDelivery(d.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setOpenDelivery(d.id); }}>
                  <td className={td}><span className="font-mono text-[12px]">{d.type}</span></td>
                  <td className={td}><Badge tone={DELIVERY_TONE[d.status]}>{d.status}</Badge>{d.error && <div className="mt-0.5 max-w-[260px] truncate text-[11px] text-fg-subtle" title={d.error}>{d.error}</div>}</td>
                  <td className={td}>{d.responseStatus ?? '—'}</td>
                  <td className={td}>{d.attempt}{d.nextAttemptAt && <div className="text-[11px] text-fg-subtle">next {fmtRelative(d.nextAttemptAt).replace(' ago', '')}</div>}</td>
                  <td className={td}>{fmtRelative(d.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {deliveries.hasNextPage && <div className="flex justify-center"><Button variant="secondary" size="sm" loading={deliveries.isFetchingNextPage} onClick={() => deliveries.fetchNextPage()}>Load more</Button></div>}

      {openDelivery && <DeliveryDetail id={openDelivery} onClose={() => setOpenDelivery(null)} />}
      {secret && <SecretOnceDialog open title="New signing secret" secret={secret} onClose={() => setSecret(null)} hint="Deliveries carry signatures for both the new and the previous secret for 24 hours, so you can update your receiver without dropping events." />}
      <Dialog open={!!editEvents} onOpenChange={(o) => { if (!o) setEditEvents(null); }}>
        {editEvents && (
          <DialogContent title="Events" className="w-[min(640px,calc(100vw-32px))]">
            <EventPicker value={editEvents} onChange={setEditEvents} />
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setEditEvents(null)}>Cancel</Button>
              <Button disabled={!editEvents.length} loading={update.isPending} onClick={() => update.mutate({ events: editEvents })}>Save</Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        {confirmDelete && (
          <DialogContent title="Delete this endpoint?" description="Pending deliveries and the delivery log are removed. This cannot be undone.">
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>Delete endpoint</Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

export function WebhooksSection() {
  const endpoints = useQuery({ queryKey: KEY, queryFn: () => api.get<WebhookEndpointDTO[]>('/webhooks'), refetchInterval: 30_000 });
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<WebhookSecretDTO | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const rows = endpoints.data ?? [];
  const current = rows.find((e) => e.id === selected);

  return (
    <section>
      <SectionHeading
        title="Webhooks"
        description="Edura POSTs signed JSON events to your endpoints (Standard Webhooks: webhook-id, webhook-timestamp, webhook-signature). Failed deliveries are retried with backoff for about a day."
        actions={!current && <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Add endpoint</Button>}
      />
      {current ? <EndpointDetail endpoint={current} onBack={() => setSelected(null)} /> : (
        <div className="flex flex-col gap-4">
          {endpoints.isLoading ? <div className="flex flex-col gap-2">{Array.from({ length: 2 }, (_, i) => <Skeleton key={i} className="h-14" />)}</div> : !rows.length ? (
            <Card><EmptyState icon={<Webhook className="h-6 w-6" />} title="No endpoints yet" description="Add an endpoint to receive events such as file.ready or contract.review_completed." /></Card>
          ) : (
            <Card className="divide-y divide-border">
              {rows.map((e) => (
                <button key={e.id} type="button" onClick={() => setSelected(e.id)} className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[13px]">{e.url}</div>
                    <div className="truncate text-[12px] text-fg-muted">{e.description || (e.events.includes('*') ? 'All events' : e.events.join(', '))}</div>
                  </div>
                  <span className="text-[12px] text-fg-subtle">Last delivery {fmtRelative(e.lastDeliveryAt).toLowerCase()}</span>
                  <Badge tone={ENDPOINT_TONE[e.status]}>{e.status}</Badge>
                </button>
              ))}
            </Card>
          )}
          <Card className="p-4">
            <div className="mb-2 text-[13px] font-medium">Verifying deliveries</div>
            <p className="mb-2 text-[12.5px] text-fg-muted">Signature: base64 HMAC-SHA256 of <code className="rounded bg-surface-2 px-1">id.timestamp.body</code> keyed with the decoded <code className="rounded bg-surface-2 px-1">whsec_</code> secret. Reject timestamps older than 5 minutes.</p>
            <CodeBlock code={VERIFY_SNIPPET} />
          </Card>
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        {open && <DialogContent title="Add webhook endpoint" className="w-[min(640px,calc(100vw-32px))]"><NewEndpointForm onCreated={(r) => { setOpen(false); setCreated(r); setSelected(r.endpoint.id); }} /></DialogContent>}
      </Dialog>
      {created && <SecretOnceDialog open title="Signing secret" secret={created.secret} onClose={() => setCreated(null)} hint="Use this secret to verify webhook signatures. Then send a test event." />}
    </section>
  );
}

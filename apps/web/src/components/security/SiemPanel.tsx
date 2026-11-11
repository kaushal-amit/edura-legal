'use client';
// Phase 5 — SIEM export: destinations, status and last error, "Send test event", ship now.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Send, Trash2, UploadCloud } from 'lucide-react';
import {
  SIEM_KINDS, SIEM_KIND_LABELS,
  type CreateSiemDestinationInput, type SiemDestinationDTO, type SiemKind, type SiemTestResultDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';
import { fmtDateTime, fmtNumber } from './shared';

const SECRET_LABEL: Record<SiemKind, string> = { webhook: 'Signing secret (HMAC-SHA256)', splunk_hec: 'HEC token', datadog: 'Datadog API key', sentinel: 'Entra client secret' };
const ENDPOINT_HINT: Record<SiemKind, string> = {
  webhook: 'POSTs JSON {events:[…]} with X-Edura-Signature: t=<unix>,v1=HMAC-SHA256(secret, "<t>.<body>").',
  splunk_hec: 'Base URL of the collector, e.g. https://splunk.firm.example:8088 (…/services/collector/event is added).',
  datadog: 'Logs intake for your site, e.g. https://http-intake.logs.datadoghq.eu',
  sentinel: 'Data collection endpoint, e.g. https://dce-xxxx.westeurope-1.ingest.monitor.azure.com',
};

function NewDestination({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<CreateSiemDestinationInput>({ kind: 'webhook', name: '', endpoint: '', secret: '', options: {}, backfillDays: 0 });
  const set = <K extends keyof CreateSiemDestinationInput>(k: K, v: CreateSiemDestinationInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const opt = (k: string, v: string) => setF((x) => ({ ...x, options: { ...x.options, [k]: v } }));
  const create = useMutation({
    mutationFn: () => api.post<SiemDestinationDTO>('/security/siem', f),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['security', 'siem'] }); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success('Destination added'); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const o = f.options as Record<string, string | undefined>;
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Type" htmlFor="sk"><Select id="sk" value={f.kind} onChange={(e) => set('kind', e.target.value as SiemKind)}>{SIEM_KINDS.map((k) => <option key={k} value={k}>{SIEM_KIND_LABELS[k]}</option>)}</Select></Field>
        <Field label="Name" htmlFor="sn"><Input id="sn" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder="SOC pipeline" /></Field>
        <Field label="Endpoint" htmlFor="se" hint={ENDPOINT_HINT[f.kind]} className="sm:col-span-2"><Input id="se" type="url" value={f.endpoint} onChange={(e) => set('endpoint', e.target.value)} /></Field>
        <Field label={SECRET_LABEL[f.kind]} htmlFor="ss" hint="Stored encrypted; never shown again."><Input id="ss" type="password" autoComplete="off" value={f.secret} onChange={(e) => set('secret', e.target.value)} /></Field>
        <Field label="Backfill" htmlFor="sb" hint="Also send events from this many days back (0–30)."><Input id="sb" type="number" min={0} max={30} value={f.backfillDays} onChange={(e) => set('backfillDays', Math.max(0, Math.min(30, Number(e.target.value) || 0)))} /></Field>
        {f.kind === 'sentinel' && (<>
          <Field label="Tenant id" htmlFor="st"><Input id="st" value={o.tenantId ?? ''} onChange={(e) => opt('tenantId', e.target.value)} /></Field>
          <Field label="App (client) id" htmlFor="sc"><Input id="sc" value={o.clientId ?? ''} onChange={(e) => opt('clientId', e.target.value)} /></Field>
          <Field label="DCR immutable id" htmlFor="sd"><Input id="sd" value={o.dcrImmutableId ?? ''} onChange={(e) => opt('dcrImmutableId', e.target.value)} placeholder="dcr-…" /></Field>
          <Field label="Stream name" htmlFor="sstr"><Input id="sstr" value={o.streamName ?? ''} onChange={(e) => opt('streamName', e.target.value)} placeholder="Custom-EduraAudit_CL" /></Field>
        </>)}
        {f.kind === 'splunk_hec' && (<>
          <Field label="Index (optional)" htmlFor="si"><Input id="si" value={o.index ?? ''} onChange={(e) => opt('index', e.target.value)} /></Field>
          <Field label="Sourcetype (optional)" htmlFor="sst"><Input id="sst" value={o.sourcetype ?? ''} onChange={(e) => opt('sourcetype', e.target.value)} placeholder="edura:audit" /></Field>
        </>)}
        {f.kind === 'datadog' && <Field label="Tags (optional)" htmlFor="stg" className="sm:col-span-2"><Input id="stg" value={o.tags ?? ''} onChange={(e) => opt('tags', e.target.value)} placeholder="env:prod,team:security" /></Field>}
      </div>
      <div className="flex justify-end"><Button type="submit" loading={create.isPending} disabled={!f.name.trim() || !f.endpoint.trim() || !f.secret.trim()}>Add destination</Button></div>
    </form>
  );
}

function statusBadge(d: SiemDestinationDTO) {
  if (!d.enabled) return <Badge>Paused</Badge>;
  if (d.status === 'ok') return <Badge tone="positive">Shipping</Badge>;
  if (d.status === 'error') return <Badge tone="negative">Failing</Badge>;
  return <Badge>Waiting</Badge>;
}

export function SiemPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'siem'], queryFn: () => api.get<SiemDestinationDTO[]>('/security/siem'), refetchInterval: 30_000 });
  const [open, setOpen] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['security', 'siem'] }); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); };
  const test = useMutation({
    mutationFn: (id: string) => api.post<SiemTestResultDTO>(`/security/siem/${id}/test`),
    onSuccess: (r) => (r.ok ? toast.success(`Test event delivered (${r.latencyMs} ms)`) : toast.error(`Test event failed: ${r.error}`)),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const ship = useMutation({ mutationFn: (id: string) => api.post(`/security/siem/${id}/ship`), onSuccess: () => { toast.success('Queued for shipping'); setTimeout(refresh, 3000); }, onError: (e) => toast.error(errorMessage(e)) });
  const toggle = useMutation({ mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch(`/security/siem/${id}`, { enabled }), onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)) });
  const remove = useMutation({ mutationFn: (id: string) => api.del(`/security/siem/${id}`), onSuccess: () => { refresh(); toast.success('Destination removed'); }, onError: (e) => toast.error(errorMessage(e)) });

  return (
    <section>
      <SectionHeading
        title="SIEM export"
        description="Audit events are shipped about once a minute in batches, resuming from the last event delivered. Failures back off from 30 seconds up to an hour."
        actions={<Button size="sm" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" /> Add destination</Button>}
      />
      {q.isLoading ? <Skeleton className="h-40 rounded-lg" /> : q.isError ? (
        <EmptyState title="Destinations could not be loaded" description={errorMessage(q.error)} action={<Button variant="outline" onClick={() => q.refetch()}>Retry</Button>} />
      ) : !q.data?.length ? (
        <EmptyState title="No SIEM destinations" description="Send audit events to Splunk, Datadog, Microsoft Sentinel or any HTTPS endpoint." action={<Button onClick={() => setOpen(true)}>Add destination</Button>} />
      ) : (
        <div className="flex flex-col gap-3">
          {q.data.map((d) => (
            <Card key={d.id} className={`p-4 ${d.status === 'error' && d.enabled ? 'border-negative' : ''}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{d.name}</span>{statusBadge(d)}<Badge>{SIEM_KIND_LABELS[d.kind]}</Badge></div>
                  <p className="mt-1 truncate font-mono text-xs text-fg-muted" title={d.endpoint}>{d.endpoint}</p>
                  <p className="mt-1 text-xs text-fg-subtle">
                    {fmtNumber(d.shipped)} shipped · {fmtNumber(d.pending)} pending · last shipped {fmtDateTime(d.lastShippedAt)}
                    {d.failures > 0 && ` · ${d.failures} failure${d.failures === 1 ? '' : 's'}, next try ${fmtDateTime(d.nextAttemptAt)}`}
                  </p>
                  {d.lastError && d.status === 'error' && <p role="alert" className="mt-2 break-words rounded-md bg-negative-soft p-2 font-mono text-xs text-negative">{d.lastError}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-xs text-fg-muted"><Switch checked={d.enabled} onCheckedChange={(v) => toggle.mutate({ id: d.id, enabled: v })} aria-label={`Enable ${d.name}`} /> Enabled</label>
                  <Button variant="outline" size="sm" onClick={() => test.mutate(d.id)} loading={test.isPending && test.variables === d.id}><Send className="h-3.5 w-3.5" /> Send test event</Button>
                  <Button variant="outline" size="sm" onClick={() => ship.mutate(d.id)} disabled={!d.enabled}><UploadCloud className="h-3.5 w-3.5" /> Ship now</Button>
                  <Button variant="ghost" size="icon" aria-label={`Remove ${d.name}`} onClick={() => { if (window.confirm(`Remove ${d.name}? Events already shipped stay in your SIEM.`)) remove.mutate(d.id); }}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Add a SIEM destination" description="Credentials are encrypted at rest and never returned." className="max-w-xl">
          <NewDestination onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </section>
  );
}

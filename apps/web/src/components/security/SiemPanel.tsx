'use client';
// Phase 5 — SIEM export: destinations, status and last error, "Send test event", ship now.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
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

const WEBHOOK_PAYLOAD = '{events:[…]}';
const WEBHOOK_SIGNATURE = 't=<unix>,v1=HMAC-SHA256(secret, "<t>.<body>")';

function NewDestination({ onDone }: { onDone: () => void }) {
  const t = useTranslations('securityL.siem');
  const qc = useQueryClient();
  const [f, setF] = useState<CreateSiemDestinationInput>({ kind: 'webhook', name: '', endpoint: '', secret: '', options: {}, backfillDays: 0 });
  const set = <K extends keyof CreateSiemDestinationInput>(k: K, v: CreateSiemDestinationInput[K]) => setF((x) => ({ ...x, [k]: v }));
  const opt = (k: string, v: string) => setF((x) => ({ ...x, options: { ...x.options, [k]: v } }));
  const create = useMutation({
    mutationFn: () => api.post<SiemDestinationDTO>('/security/siem', f),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['security', 'siem'] }); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success(t('added')); onDone(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const o = f.options as Record<string, string | undefined>;
  return (
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('type')} htmlFor="sk"><Select id="sk" value={f.kind} onChange={(e) => set('kind', e.target.value as SiemKind)}>{SIEM_KINDS.map((k) => <option key={k} value={k}>{SIEM_KIND_LABELS[k]}</option>)}</Select></Field>
        <Field label={t('name')} htmlFor="sn"><Input id="sn" value={f.name} onChange={(e) => set('name', e.target.value)} placeholder={t('namePlaceholder')} /></Field>
        <Field label={t('endpoint')} htmlFor="se" hint={f.kind === 'webhook' ? t('endpointHint.webhook', { payload: WEBHOOK_PAYLOAD, signature: WEBHOOK_SIGNATURE }) : t(`endpointHint.${f.kind}`)} className="sm:col-span-2"><Input id="se" type="url" value={f.endpoint} onChange={(e) => set('endpoint', e.target.value)} /></Field>
        <Field label={t(`secretLabel.${f.kind}`)} htmlFor="ss" hint={t('storedEncrypted')}><Input id="ss" type="password" autoComplete="off" value={f.secret} onChange={(e) => set('secret', e.target.value)} /></Field>
        <Field label={t('backfill')} htmlFor="sb" hint={t('backfillHint')}><Input id="sb" type="number" min={0} max={30} value={f.backfillDays} onChange={(e) => set('backfillDays', Math.max(0, Math.min(30, Number(e.target.value) || 0)))} /></Field>
        {f.kind === 'sentinel' && (<>
          <Field label={t('tenantId')} htmlFor="st"><Input id="st" value={o.tenantId ?? ''} onChange={(e) => opt('tenantId', e.target.value)} /></Field>
          <Field label={t('appId')} htmlFor="sc"><Input id="sc" value={o.clientId ?? ''} onChange={(e) => opt('clientId', e.target.value)} /></Field>
          <Field label={t('dcrId')} htmlFor="sd"><Input id="sd" value={o.dcrImmutableId ?? ''} onChange={(e) => opt('dcrImmutableId', e.target.value)} placeholder="dcr-…" /></Field>
          <Field label={t('streamName')} htmlFor="sstr"><Input id="sstr" value={o.streamName ?? ''} onChange={(e) => opt('streamName', e.target.value)} placeholder="Custom-EduraAudit_CL" /></Field>
        </>)}
        {f.kind === 'splunk_hec' && (<>
          <Field label={t('indexOptional')} htmlFor="si"><Input id="si" value={o.index ?? ''} onChange={(e) => opt('index', e.target.value)} /></Field>
          <Field label={t('sourcetypeOptional')} htmlFor="sst"><Input id="sst" value={o.sourcetype ?? ''} onChange={(e) => opt('sourcetype', e.target.value)} placeholder="edura:audit" /></Field>
        </>)}
        {f.kind === 'datadog' && <Field label={t('tagsOptional')} htmlFor="stg" className="sm:col-span-2"><Input id="stg" value={o.tags ?? ''} onChange={(e) => opt('tags', e.target.value)} placeholder="env:prod,team:security" /></Field>}
      </div>
      <div className="flex justify-end"><Button type="submit" loading={create.isPending} disabled={!f.name.trim() || !f.endpoint.trim() || !f.secret.trim()}>{t('addDestination')}</Button></div>
    </form>
  );
}

function statusBadge(d: SiemDestinationDTO, t: ReturnType<typeof useTranslations>) {
  if (!d.enabled) return <Badge>{t('paused')}</Badge>;
  if (d.status === 'ok') return <Badge tone="positive">{t('shipping')}</Badge>;
  if (d.status === 'error') return <Badge tone="negative">{t('failing')}</Badge>;
  return <Badge>{t('waiting')}</Badge>;
}

export function SiemPanel() {
  const t = useTranslations('securityL.siem');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'siem'], queryFn: () => api.get<SiemDestinationDTO[]>('/security/siem'), refetchInterval: 30_000 });
  const [open, setOpen] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['security', 'siem'] }); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); };
  const test = useMutation({
    mutationFn: (id: string) => api.post<SiemTestResultDTO>(`/security/siem/${id}/test`),
    onSuccess: (r) => (r.ok ? toast.success(t('testDelivered', { ms: r.latencyMs })) : toast.error(t('testFailed', { error: r.error ?? '' }))),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const ship = useMutation({ mutationFn: (id: string) => api.post(`/security/siem/${id}/ship`), onSuccess: () => { toast.success(t('queued')); setTimeout(refresh, 3000); }, onError: (e) => toast.error(errorMessage(e)) });
  const toggle = useMutation({ mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.patch(`/security/siem/${id}`, { enabled }), onSuccess: refresh, onError: (e) => toast.error(errorMessage(e)) });
  const remove = useMutation({ mutationFn: (id: string) => api.del(`/security/siem/${id}`), onSuccess: () => { refresh(); toast.success(t('removed')); }, onError: (e) => toast.error(errorMessage(e)) });

  return (
    <section>
      <SectionHeading
        title={t('title')}
        description={t('description')}
        actions={<Button size="sm" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" /> {t('addDestination')}</Button>}
      />
      {q.isLoading ? <Skeleton className="h-40 rounded-lg" /> : q.isError ? (
        <EmptyState title={t('loadError')} description={errorMessage(q.error)} action={<Button variant="outline" onClick={() => q.refetch()}>{t('retry')}</Button>} />
      ) : !q.data?.length ? (
        <EmptyState title={t('emptyTitle')} description={t('emptyDescription')} action={<Button onClick={() => setOpen(true)}>{t('addDestination')}</Button>} />
      ) : (
        <div className="flex flex-col gap-3">
          {q.data.map((d) => (
            <Card key={d.id} className={`p-4 ${d.status === 'error' && d.enabled ? 'border-negative' : ''}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{d.name}</span>{statusBadge(d, t)}<Badge>{SIEM_KIND_LABELS[d.kind]}</Badge></div>
                  <p className="mt-1 truncate font-mono text-xs text-fg-muted" title={d.endpoint}>{d.endpoint}</p>
                  <p className="mt-1 text-xs text-fg-subtle">
                    {t('shippedLine', { shipped: fmtNumber(d.shipped), pending: fmtNumber(d.pending), when: fmtDateTime(d.lastShippedAt) })}
                    {d.failures > 0 && ` · ${t('failuresLine', { count: d.failures, when: fmtDateTime(d.nextAttemptAt) })}`}
                  </p>
                  {d.lastError && d.status === 'error' && <p role="alert" className="mt-2 break-words rounded-md bg-negative-soft p-2 font-mono text-xs text-negative">{d.lastError}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-xs text-fg-muted"><Switch checked={d.enabled} onCheckedChange={(v) => toggle.mutate({ id: d.id, enabled: v })} aria-label={t('enableName', { name: d.name })} /> {t('enabled')}</label>
                  <Button variant="outline" size="sm" onClick={() => test.mutate(d.id)} loading={test.isPending && test.variables === d.id}><Send className="h-3.5 w-3.5" /> {t('sendTest')}</Button>
                  <Button variant="outline" size="sm" onClick={() => ship.mutate(d.id)} disabled={!d.enabled}><UploadCloud className="h-3.5 w-3.5" /> {t('shipNow')}</Button>
                  <Button variant="ghost" size="icon" aria-label={t('removeName', { name: d.name })} onClick={() => { if (window.confirm(t('removeConfirm', { name: d.name }))) remove.mutate(d.id); }}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('addTitle')} description={t('addDescription')} className="max-w-xl">
          <NewDestination onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </section>
  );
}

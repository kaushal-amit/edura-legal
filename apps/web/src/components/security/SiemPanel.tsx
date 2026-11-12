'use client';
// Phase 5 — SIEM export: destinations, status and last error, "Send test event", ship now.
import { useState } from 'react';
import { z } from 'zod';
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
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, ErrorState, Input, Select, Skeleton, Switch } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { fmtDateTime, fmtNumber } from './shared';
import { SettingsSection } from '@/components/ui';
import { confirmAsync } from '@/components/common/confirm';

const WEBHOOK_PAYLOAD = '{events:[…]}';
const WEBHOOK_SIGNATURE = 't=<unix>,v1=HMAC-SHA256(secret, "<t>.<body>")';

const destSchema = z.object({
  kind: z.enum(SIEM_KINDS),
  name: z.string().trim().min(1).max(120),
  endpoint: z.string().trim().min(1).url(),
  secret: z.string().trim().min(1),
  backfillDays: z.coerce.number().int().min(0).max(30),
  options: z.record(z.string()),
});

function NewDestination({ onDone }: { onDone: () => void }) {
  const t = useTranslations('securityL.siem');
  const qc = useQueryClient();
  const form = useZodForm(destSchema, { defaultValues: { kind: 'webhook' as SiemKind, name: '', endpoint: '', secret: '', backfillDays: 0, options: {} as Record<string, string> } });
  const kind = form.watch('kind');
  const create = useMutation({
    mutationFn: (v: z.output<typeof destSchema>) => {
      const options = Object.fromEntries(Object.entries(v.options).filter(([, x]) => x));
      return api.post<SiemDestinationDTO>('/security/siem', { ...v, options } satisfies CreateSiemDestinationInput);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['security', 'siem'] }); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success(t('added')); onDone(); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const opt = (name: string, label: string, placeholder?: string, wide?: boolean) => (
    <FormField key={name} form={form} name={`options.${name}`} label={label} className={wide ? 'sm:col-span-2' : undefined}>
      {(f) => <Input placeholder={placeholder} {...f} />}
    </FormField>
  );
  return (
    <Form form={form} className="flex flex-col gap-3" onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField form={form} name="kind" label={t('type')}>
          {(f) => <Select {...f}>{SIEM_KINDS.map((k) => <option key={k} value={k}>{SIEM_KIND_LABELS[k]}</option>)}</Select>}
        </FormField>
        <FormField form={form} name="name" label={t('name')} required>
          {(f) => <Input placeholder={t('namePlaceholder')} {...f} />}
        </FormField>
        <FormField form={form} name="endpoint" label={t('endpoint')} required className="sm:col-span-2"
          hint={kind === 'webhook' ? t('endpointHint.webhook', { payload: WEBHOOK_PAYLOAD, signature: WEBHOOK_SIGNATURE }) : t(`endpointHint.${kind}`)}>
          {(f) => <Input type="url" inputMode="url" {...f} />}
        </FormField>
        <FormField form={form} name="secret" label={t(`secretLabel.${kind}`)} hint={t('storedEncrypted')} required>
          {(f) => <Input type="password" autoComplete="off" {...f} />}
        </FormField>
        <FormField form={form} name="backfillDays" label={t('backfill')} hint={t('backfillHint')}>
          {(f) => <Input type="number" inputMode="numeric" min={0} max={30} {...f} />}
        </FormField>
        {kind === 'sentinel' && (<>
          {opt('tenantId', t('tenantId'))}
          {opt('clientId', t('appId'))}
          {opt('dcrImmutableId', t('dcrId'), 'dcr-…')}
          {opt('streamName', t('streamName'), 'Custom-EduraAudit_CL')}
        </>)}
        {kind === 'splunk_hec' && (<>
          {opt('index', t('indexOptional'))}
          {opt('sourcetype', t('sourcetypeOptional'), 'edura:audit')}
        </>)}
        {kind === 'datadog' && opt('tags', t('tagsOptional'), 'env:prod,team:security', true)}
      </div>
      <FormRootError form={form} />
      <div className="flex justify-end"><SubmitButton form={form}>{t('addDestination')}</SubmitButton></div>
    </Form>
  );
}

function statusBadge(d: SiemDestinationDTO, t: ReturnType<typeof useTranslations>) {
  if (!d.enabled) return <Badge>{t('paused')}</Badge>;
  if (d.status === 'ok') return <Badge variant="dot" tone="positive">{t('shipping')}</Badge>;
  if (d.status === 'error') return <Badge variant="dot" tone="negative">{t('failing')}</Badge>;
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
    <SettingsSection
        title={t('title')}
        description={t('description')}
        actions={<Button size="sm" onClick={() => setOpen(true)}><Plus className="h-3.5 w-3.5" /> {t('addDestination')}</Button>}>
      {q.isLoading ? <Skeleton className="h-40 rounded-lg" /> : q.isError ? (
        <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />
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
                  <Button variant="secondary" size="sm" onClick={() => test.mutate(d.id)} loading={test.isPending && test.variables === d.id}><Send className="h-3.5 w-3.5" /> {t('sendTest')}</Button>
                  <Button variant="secondary" size="sm" onClick={() => ship.mutate(d.id)} disabled={!d.enabled}><UploadCloud className="h-3.5 w-3.5" /> {t('shipNow')}</Button>
                  <Button variant="ghost" size="icon" aria-label={t('removeName', { name: d.name })} onClick={() => { void confirmAsync(t('removeConfirm', { name: d.name })).then((ok) => { if (ok) remove.mutate(d.id); }); }}><Trash2 className="h-4 w-4" /></Button>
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
    </SettingsSection>
  );
}

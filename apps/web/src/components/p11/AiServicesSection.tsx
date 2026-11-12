'use client';
// Phase 11 — B3: Settings → AI services. Optional services whose data handling differs from the standard commitments:
// admins read the region, retention, subprocessors and data-handling summary, accept, then switch the service on or off.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe2, Mic, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useFormatter, useTranslations } from 'next-intl';
import { z } from 'zod';
import type { AiServiceDTO, AiServiceId } from '@edura/shared';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, ErrorState, Notice, SettingsSection, Skeleton, StatusDot, Switch } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { api } from '@/lib/api';
import { FEATURES_QUERY_KEY } from '@/lib/features';
import { errorMessage } from '@/lib/hooks';

const KEY = ['ai-services'] as const;
const ICONS: Record<AiServiceId, typeof Globe2> = { web_search_provider: Globe2, browser_dictation: Mic };
const schema = z.object({ confirm: z.boolean().refine((v) => v, { message: 'validation.confirmRequired' }) });

/** The disclosure, shown in the list and in the acceptance dialog. Service texts are translated by id. */
function Details({ s }: { s: AiServiceDTO }) {
  const t = useTranslations('p11.services');
  const rows: [string, React.ReactNode][] = [
    [t('region'), t(`items.${s.id}.region`)],
    [t('retention'), t(`items.${s.id}.retention`)],
    [t('subprocessors'), s.subprocessors.map((x) => (x.startsWith('The ') ? t(`items.${s.id}.subprocessor`) : x)).join(', ')],
    [t('dataHandling'), t(`items.${s.id}.dataHandling`)],
    [t('hipaa'), s.hipaaEligible ? t('hipaaYes') : t('hipaaNo')],
  ];
  return (
    <dl className="grid gap-x-4 gap-y-2 text-ui sm:grid-cols-[160px_minmax(0,1fr)]">
      {rows.map(([k, v]) => (
        <React.Fragment key={k}>
          <dt className="text-xs font-medium text-fg-subtle sm:pt-px">{k}</dt>
          <dd className="leading-relaxed text-fg-muted">{v}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

function AcceptDialog({ s, onDone }: { s: AiServiceDTO; onDone: () => void }) {
  const t = useTranslations('p11.services');
  const qc = useQueryClient();
  const form = useZodForm(schema, { defaultValues: { confirm: false } });
  const accept = useMutation({
    mutationFn: () => api.post<AiServiceDTO[]>(`/ai-services/${s.id}/accept`, { version: s.version, confirm: true }),
    onSuccess: (data) => {
      qc.setQueryData(KEY, data);
      qc.invalidateQueries({ queryKey: FEATURES_QUERY_KEY });
      qc.invalidateQueries({ queryKey: ['admin-features'] });
      qc.invalidateQueries({ queryKey: ['ai-service-notices'] });
      toast.success(t('acceptedToast', { name: t(`items.${s.id}.name`) }));
      onDone();
    },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <DialogContent title={t('dialogTitle', { name: t(`items.${s.id}.name`) })} description={t('dialogIntro')} className="w-[min(640px,calc(100vw-32px))]">
      <Form form={form} onSubmit={() => accept.mutateAsync().catch(() => undefined)} className="flex flex-col gap-4">
        <div className="rounded-lg border border-border bg-surface-raised p-4"><Details s={s} /></div>
        {!s.hipaaEligible && <Notice tone="warning">{t('hipaaWarning')}</Notice>}
        <FormField form={form} name="confirm" label={t('confirmLabel')}
          render={({ value, setValue, id, invalid }) => (
            <label htmlFor={id} className="flex cursor-pointer items-start gap-2.5 text-ui text-fg">
              <Checkbox id={id} checked={value === true} aria-invalid={invalid} onCheckedChange={(v) => setValue(v === true)} className="mt-0.5" />
              <span>{t('confirm')}</span>
            </label>
          )} />
        <FormRootError form={form} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onDone}>{t('cancel')}</Button>
          <SubmitButton form={form} loading={accept.isPending}>{t('accept')}</SubmitButton>
        </div>
      </Form>
    </DialogContent>
  );
}

function ServiceCard({ s }: { s: AiServiceDTO }) {
  const t = useTranslations('p11.services');
  const format = useFormatter();
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const Icon = ICONS[s.id] ?? ShieldCheck;
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.put<AiServiceDTO[]>(`/ai-services/${s.id}`, { enabled }),
    onMutate: async (enabled) => {
      await qc.cancelQueries({ queryKey: KEY });
      const prev = qc.getQueryData<AiServiceDTO[]>(KEY);
      qc.setQueryData<AiServiceDTO[]>(KEY, (list) => list?.map((x) => (x.id === s.id ? { ...x, status: enabled ? 'enabled' : 'disabled' } : x)));
      return { prev };
    },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(KEY, ctx.prev); toast.error(errorMessage(e)); },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: KEY });
      qc.invalidateQueries({ queryKey: FEATURES_QUERY_KEY });
      qc.invalidateQueries({ queryKey: ['admin-features'] });
    },
  });
  const name = t(`items.${s.id}.name`);
  const accepted = s.status !== 'not_accepted';
  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-border bg-surface-raised text-fg-muted"><Icon className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium text-fg">{name}</h3>
            <StatusDot tone={s.status === 'enabled' ? 'positive' : s.status === 'disabled' ? 'neutral' : 'caution'} label={t(`status.${s.status}`)} />
          </div>
          <p className="mt-0.5 text-ui text-fg-muted">{t(`items.${s.id}.description`)}</p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {s.features.map((f, i) => <Badge key={f} variant="outline">{t('turnsOn', { feature: s.featureLabels[i] ?? f })}</Badge>)}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {accepted
            ? <Switch checked={s.status === 'enabled'} onCheckedChange={(v) => toggle.mutate(v)} aria-label={t('toggle', { name })} />
            : <Button size="sm" onClick={() => setOpen(true)}>{s.needsReacceptance ? t('reaccept') : t('review')}</Button>}
        </div>
      </div>
      {s.needsReacceptance && <Notice tone="warning">{t('changed')}</Notice>}
      <Details s={s} />
      {accepted && s.acceptedAt && (
        <p className="text-xs text-fg-subtle">{t('acceptedBy', { name: s.acceptedBy?.name ?? t('someone'), date: format.dateTime(new Date(s.acceptedAt), { dateStyle: 'medium' }), version: s.acceptedVersion ?? '' })}</p>
      )}
      <Dialog open={open} onOpenChange={setOpen}>{open && <AcceptDialog s={s} onDone={() => setOpen(false)} />}</Dialog>
    </Card>
  );
}

export function AiServicesSection() {
  const t = useTranslations('p11.services');
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<AiServiceDTO[]>('/ai-services') });
  return (
    <SettingsSection title={t('title')} description={t('description')}>
      {q.isLoading && <div className="flex flex-col gap-3">{[0, 1].map((i) => <Skeleton key={i} className="h-56 rounded-lg" />)}</div>}
      {q.isError && <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />}
      {q.data?.map((s) => <ServiceCard key={s.id} s={s} />)}
      <p className="text-xs text-fg-subtle">{t('footer')}</p>
    </SettingsSection>
  );
}

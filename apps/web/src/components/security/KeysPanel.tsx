'use client';
// Phase 5 — customer-managed keys: configure, test (round trip), enable, rotate, check, switch back.
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { FlaskConical, KeyRound, RefreshCw, RotateCw } from 'lucide-react';
import type { KeyConfigInput, KeyTestResultDTO, SecurityKeyDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, ErrorState, Field, Input, Select, Skeleton } from '@/components/ui';
import { Form, FormField, useZodForm } from '@/components/ui/form';
import { fmtDateTime } from './shared';
import { SettingsSection } from '@/components/ui';
import { confirmAsync } from '@/components/common/confirm';

// Mirrors KeyConfigSchema (VaultTransitConfigSchema / AwsKmsConfigSchema): only the chosen provider's fields are checked.
const req = (max: number) => z.string().trim().min(1).max(max);
const opt = (max: number) => z.string().trim().max(max);
const url = z.string().trim().url().max(500);
const PROVIDER_FIELDS = {
  vault_transit: {
    address: z.string().trim().min(1).pipe(url), token: req(4000),
    keyName: req(200).regex(/^[A-Za-z0-9_.-]+$/, { message: 'validation.keyName' }),
    mount: opt(200).regex(/^[A-Za-z0-9_\-/]*$/, { message: 'validation.invalid' }), namespace: opt(200),
  },
  aws_kms: {
    region: req(40).regex(/^[a-z0-9-]+$/, { message: 'validation.region' }), keyId: req(400), accessKeyId: req(200),
    secretAccessKey: req(400), sessionToken: opt(4000), endpoint: z.union([z.literal(''), url]),
  },
} as const;
const keySchema = z.object({
  provider: z.enum(['vault_transit', 'aws_kms']),
  address: z.string(), token: z.string(), keyName: z.string(), mount: z.string(), namespace: z.string(),
  region: z.string(), keyId: z.string(), accessKeyId: z.string(), secretAccessKey: z.string(), sessionToken: z.string(), endpoint: z.string(),
}).superRefine((f, ctx) => {
  for (const [name, schema] of Object.entries(PROVIDER_FIELDS[f.provider]) as [keyof Form, z.ZodTypeAny][]) {
    const r = schema.safeParse(f[name]);
    if (!r.success) ctx.addIssue({ ...(r.error.issues[0] as z.IssueData), path: [name] });
  }
});
type Form = z.input<typeof keySchema>;
type Provider = Form['provider'];
const EMPTY: Form = {
  provider: 'vault_transit', address: '', token: '', keyName: '', mount: 'transit', namespace: '',
  region: 'eu-west-1', keyId: '', accessKeyId: '', secretAccessKey: '', sessionToken: '', endpoint: '',
};
function toInput(f: Form): KeyConfigInput {
  return f.provider === 'vault_transit'
    ? { provider: 'vault_transit', address: f.address.trim(), token: f.token.trim(), keyName: f.keyName.trim(), ...(f.mount.trim() ? { mount: f.mount.trim() } : {}), ...(f.namespace.trim() ? { namespace: f.namespace.trim() } : {}) }
    : { provider: 'aws_kms', region: f.region.trim(), keyId: f.keyId.trim(), accessKeyId: f.accessKeyId.trim(), secretAccessKey: f.secretAccessKey.trim(), ...(f.sessionToken.trim() ? { sessionToken: f.sessionToken.trim() } : {}), ...(f.endpoint.trim() ? { endpoint: f.endpoint.trim() } : {}) };
}
const PROVIDER_LABEL: Record<string, string> = { vault_transit: 'HashiCorp Vault Transit', aws_kms: 'AWS KMS' };

function StatusBadge({ k }: { k: SecurityKeyDTO }) {
  const t = useTranslations('securityL.keys');
  if (k.provider === 'local') return <Badge>{t('platformKeyBadge')}</Badge>;
  if (k.status === 'active') return <Badge variant="dot" tone="positive">{t('active')}</Badge>;
  if (k.status === 'revoked') return <Badge variant="dot" tone="negative">{t('revokedBadge')}</Badge>;
  return <Badge variant="dot" tone="negative">{t('unreachable')}</Badge>;
}

export function KeysPanel() {
  const t = useTranslations('securityL.keys');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'keys'], queryFn: () => api.get<SecurityKeyDTO>('/security/keys') });
  // The key settings form: validated before a round-trip test or enabling; any change clears the last test result.
  const form = useZodForm(keySchema, { defaultValues: EMPTY });
  const [tested, setTested] = useState<KeyTestResultDTO | null>(null);
  const [open, setOpen] = useState(false);
  const [rotateRef, setRotateRef] = useState('');
  useEffect(() => {
    const sub = form.watch((_v, { name }) => { if (name) setTested(null); });
    return () => sub.unsubscribe();
  }, [form]);
  const provider = form.watch('provider');
  const done = (data: SecurityKeyDTO, msg: string) => { qc.setQueryData(['security', 'keys'], data); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success(msg); };

  const test = useMutation({ mutationFn: (f: Form) => api.post<KeyTestResultDTO>('/security/keys/test', toInput(f)), onSuccess: setTested, onError: (e) => toast.error(errorMessage(e)) });
  const enable = useMutation({
    mutationFn: (f: Form) => api.put<SecurityKeyDTO>('/security/keys', toInput(f)),
    onSuccess: (d) => { done(d, t('enabledToast')); setOpen(false); form.reset(EMPTY); setTested(null); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rotate = useMutation({
    mutationFn: () => api.post<SecurityKeyDTO>('/security/keys/rotate', rotateRef.trim() ? { keyRef: rotateRef.trim() } : {}),
    onSuccess: (d) => { done(d, t('rewrapped')); setRotateRef(''); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const check = useMutation({
    mutationFn: () => api.post<SecurityKeyDTO>('/security/keys/check'),
    onSuccess: (d) => { done(d, d.status === 'active' ? t('reachable') : t('checkFailed')); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const disable = useMutation({
    mutationFn: () => api.del<SecurityKeyDTO>('/security/keys'),
    onSuccess: (d) => done(d, t('switchedBack')), onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading) return <Skeleton className="h-64 rounded-lg" />;
  if (q.isError || !q.data) return <ErrorState title={t('loadError')} description={errorMessage(q.error)} onRetry={() => q.refetch()} />;
  const k = q.data;
  const external = k.provider !== 'local';
  const runTest = form.handleSubmit((v) => test.mutate(v));
  const runEnable = form.handleSubmit((v) => enable.mutate(v));

  return (
    <SettingsSection
        title={t('title')}
        description={t('description')}
        actions={<StatusBadge k={k} />}>
      <Card className={`mb-4 p-4 ${external && k.status !== 'active' ? 'border-negative' : ''}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-medium"><KeyRound className="h-4 w-4 text-fg-muted" /> {k.provider === 'local' ? t('platformManaged') : PROVIDER_LABEL[k.provider]}</div>
            <p className="mt-1 max-w-2xl text-ui text-fg-muted">{k.custody}</p>
            {external && (
              <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
                {Object.entries(k.details).map(([n, v]) => (
                  <div key={n} className="flex min-w-0 gap-2"><dt className="text-fg-subtle">{n}</dt><dd className="truncate font-mono" title={v}>{v}</dd></div>
                ))}
                <div className="flex gap-2"><dt className="text-fg-subtle">{t('lastChecked')}</dt><dd>{fmtDateTime(k.lastCheckedAt)}</dd></div>
                <div className="flex gap-2"><dt className="text-fg-subtle">{t('rotated')}</dt><dd>{fmtDateTime(k.rotatedAt)}</dd></div>
              </dl>
            )}
            {external && k.status !== 'active' && (
              <p role="alert" className="mt-3 rounded-md bg-negative-soft p-2.5 text-xs text-negative">
                {k.status === 'revoked'
                  ? t('revokedMessage')
                  : t('unreachableMessage')}
                {k.error && <span className="mt-1 block font-mono">{k.error}</span>}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {external && <Button variant="secondary" size="sm" onClick={() => check.mutate()} loading={check.isPending}><RefreshCw className="h-3.5 w-3.5" /> {t('checkNow')}</Button>}
            <Button size="sm" onClick={() => setOpen(true)}>{external ? t('replaceKey') : t('useOwnKey')}</Button>
          </div>
        </div>
        {external && (
          <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-4">
            <Field label={t('rotate')} htmlFor="rotate-ref" hint={t('rotateHint')} className="min-w-[240px] flex-1">
              <Input id="rotate-ref" value={rotateRef} onChange={(e) => setRotateRef(e.target.value)} placeholder={k.keyRef ?? ''} />
            </Field>
            <Button variant="secondary" onClick={() => rotate.mutate()} loading={rotate.isPending} disabled={k.status !== 'active'}><RotateCw className="h-4 w-4" /> {t('rewrap')}</Button>
            <Button
              variant="ghost"
              onClick={() => { void confirmAsync(t('switchConfirm')).then((ok) => { if (ok) disable.mutate(); }); }}
              loading={disable.isPending}
              disabled={k.status !== 'active'}
            >
              {t('usePlatformKey')}
            </Button>
          </div>
        )}
      </Card>

      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setTested(null); }}>
        <DialogContent title={external ? t('replaceTitle') : t('useOwnTitle')} description={t('dialogDescription')} className="max-w-xl">
          <Form form={form} className="flex flex-col gap-3" onSubmit={(v) => (tested?.ok ? enable.mutate(v) : test.mutate(v))}>
            <FormField form={form} name="provider" label={t('provider')}>
              {(f) => (
                <Select {...f}>
                  <option value="vault_transit">HashiCorp Vault Transit</option>
                  <option value="aws_kms">AWS KMS</option>
                </Select>
              )}
            </FormField>
            {provider === 'vault_transit' ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField form={form} name="address" label={t('vaultAddress')} className="sm:col-span-2" required>{(f) => <Input type="url" maxLength={500} placeholder="https://vault.firm.example:8200" {...f} />}</FormField>
                <FormField form={form} name="keyName" label={t('keyName')} required>{(f) => <Input maxLength={200} placeholder="edura-workspace" {...f} />}</FormField>
                <FormField form={form} name="mount" label={t('transitMount')}>{(f) => <Input maxLength={200} {...f} />}</FormField>
                <FormField form={form} name="token" label={t('token')} hint={t('tokenHint')} required>{(f) => <Input type="password" autoComplete="off" {...f} />}</FormField>
                <FormField form={form} name="namespace" label={t('namespace')}>{(f) => <Input maxLength={200} {...f} />}</FormField>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField form={form} name="keyId" label={t('keyArn')} className="sm:col-span-2" required>{(f) => <Input maxLength={400} placeholder="arn:aws:kms:eu-west-1:111122223333:key/…" {...f} />}</FormField>
                <FormField form={form} name="region" label={t('region')} required>{(f) => <Input maxLength={40} {...f} />}</FormField>
                <FormField form={form} name="endpoint" label={t('endpointOptional')}>{(f) => <Input type="url" maxLength={500} placeholder={t('endpointPlaceholder')} {...f} />}</FormField>
                <FormField form={form} name="accessKeyId" label={t('accessKeyId')} required>{(f) => <Input autoComplete="off" maxLength={200} {...f} />}</FormField>
                <FormField form={form} name="secretAccessKey" label={t('secretAccessKey')} hint={t('secretAccessKeyHint')} required>{(f) => <Input type="password" autoComplete="off" {...f} />}</FormField>
                <FormField form={form} name="sessionToken" label={t('sessionToken')} className="sm:col-span-2">{(f) => <Input type="password" autoComplete="off" {...f} />}</FormField>
              </div>
            )}
            {tested && (
              <p role="status" className={`rounded-md p-2.5 text-xs ${tested.ok ? 'bg-positive-soft text-positive' : 'bg-negative-soft text-negative'}`}>
                {tested.ok ? t('roundTripOk', { ms: tested.latencyMs }) : t('testFailed', { error: tested.error ?? '' })}
              </p>
            )}
            <p className="text-xs text-fg-muted">{t('revokeWarning')}</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => void runTest()} loading={test.isPending}><FlaskConical className="h-4 w-4" /> {t('testRoundTrip')}</Button>
              <Button type="button" onClick={() => void runEnable()} loading={enable.isPending} disabled={!tested?.ok}>{t('enable')}</Button>
            </div>
          </Form>
        </DialogContent>
      </Dialog>
    </SettingsSection>
  );
}

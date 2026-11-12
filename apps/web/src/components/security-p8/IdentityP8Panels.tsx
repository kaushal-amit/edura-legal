'use client';
// Phase 8 — S: admin panels shown in Settings → Identity: the workspace MFA requirement (with each member's status and a
// reset for lost devices) and OpenID Connect sign-in alongside SAML.
import { useEffect } from 'react';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, FlaskConical, ShieldCheck } from 'lucide-react';
import type { AuthPolicyDTO, OidcConfigDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Button, Card, ErrorState, Input, Select, Skeleton, Switch } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { copyText } from './MfaParts';
import { StatusDot, Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { SettingsSection } from '@/components/ui';
import { confirmAsync } from '@/components/common/confirm';


function Toggle({ id, title, description, checked, onChange }: { id: string; title: string; description: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <label htmlFor={id} className="text-sm font-medium">{title}</label>
        <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{description}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

export function MfaPolicyPanel() {
  const t = useTranslations('securityP8.policy');
  const qc = useQueryClient();
  const me = useMe();
  const policy = useQuery({ queryKey: ['security', 'auth-policy'], queryFn: () => api.get<AuthPolicyDTO>('/security/auth-policy') });
  const save = useMutation({
    mutationFn: (requireMfa: boolean) => api.put<AuthPolicyDTO>('/security/auth-policy', { requireMfa }),
    onMutate: async (requireMfa) => {
      await qc.cancelQueries({ queryKey: ['security', 'auth-policy'] });
      const prev = qc.getQueryData<AuthPolicyDTO>(['security', 'auth-policy']);
      if (prev) qc.setQueryData<AuthPolicyDTO>(['security', 'auth-policy'], { ...prev, requireMfa });
      return { prev };
    },
    onSuccess: (r) => { qc.setQueryData(['security', 'auth-policy'], r); toast.success(t('saved')); },
    onError: (e, _v, ctx) => { if (ctx?.prev) qc.setQueryData(['security', 'auth-policy'], ctx.prev); toast.error(errorMessage(e)); },
  });
  const reset = useMutation({
    mutationFn: (userId: string) => api.del(`/security/auth-policy/mfa/${userId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['security', 'auth-policy'] }); toast.success(t('resetDone')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const p = policy.data;
  const withoutMfa = p ? p.members.filter((m) => !m.mfaEnabled && !m.ssoOnly).length : 0;
  return (
    <SettingsSection title={t('title')} description={t('description')}>
      {!p ? <Skeleton className="h-40 w-full" /> : (
        <Card className="overflow-hidden">
          <div className="p-5">
            <Toggle id="require-mfa" title={t('requireMfa')} description={t('requireMfaHint')} checked={p.requireMfa} onChange={(v) => save.mutate(v)} />
            {p.requireMfa && withoutMfa > 0 && <p className="mt-3 text-xs text-caution">{t('pending', { count: withoutMfa })}</p>}
          </div>
          <Table>
            <TableHeader><TableRow><TableHead>{t('member')}</TableHead><TableHead>{t('role')}</TableHead><TableHead>{t('status')}</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {p.members.map((m) => (
                <TableRow key={m.userId}>
                  <TableCell><div className="font-medium">{m.name}</div><div className="text-xs text-fg-subtle">{m.email}</div></TableCell>
                  <TableCell className="capitalize">{m.role}</TableCell>
                  <TableCell>
                    {m.ssoOnly ? <StatusDot tone="info" label={t('sso')} /> : m.mfaEnabled ? <StatusDot tone="positive" label={t('on')} /> : <StatusDot tone={p.requireMfa ? 'caution' : 'neutral'} label={t('off')} />}
                  </TableCell>
                  <TableCell className="text-right">
                    {m.mfaEnabled && m.userId !== me.data?.user.id && (m.role !== 'owner' || me.data?.role === 'owner') && (
                      <Button size="sm" variant="ghost" loading={reset.isPending && reset.variables === m.userId}
                        onClick={() => { void confirmAsync(t('resetConfirm', { name: m.name })).then((ok) => { if (ok) reset.mutate(m.userId); }); }}>
                        {t('reset')}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </SettingsSection>
  );
}

const oidcSchema = z.object({
  enabled: z.boolean(),
  enforced: z.boolean(),
  issuer: z.string().trim().max(1024).refine((v) => !v || /^https?:\/\/\S+$/i.test(v), { message: 'validation.url' }),
  discoveryUrl: z.string().trim().max(2048).refine((v) => !v || /^https?:\/\/\S+$/i.test(v), { message: 'validation.url' }),
  clientId: z.string().trim().max(512),
  clientSecret: z.string(),
  scopes: z.string().trim().max(500),
  emailDomains: z.string(),
  jitProvisioning: z.boolean(),
  defaultRole: z.enum(['member', 'viewer', 'admin']),
});
type OidcValues = z.input<typeof oidcSchema>;
const valuesOf = (c: OidcConfigDTO): OidcValues => ({
  enabled: c.enabled, enforced: c.enforced, issuer: c.issuer, discoveryUrl: c.discoveryUrl, clientId: c.clientId, clientSecret: '',
  scopes: c.scopes, emailDomains: c.emailDomains.join(', '), jitProvisioning: c.jitProvisioning, defaultRole: c.defaultRole as OidcValues['defaultRole'],
});
const parseDomains = (s: string) => s.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);

export function OidcPanel() {
  const t = useTranslations('securityP8.oidc');
  const config = useQuery({ queryKey: ['identity', 'oidc'], queryFn: () => api.get<OidcConfigDTO>('/sso/oidc/config') });
  const c = config.data;
  return (
    <SettingsSection title={t('title')} description={t('description')} actions={c?.enabled ? <StatusDot tone="positive" label={t('on')} /> : undefined}>
      {config.isError ? <ErrorState compact title={t('title')} description={errorMessage(config.error)} onRetry={() => config.refetch()} />
        : !c ? <Skeleton className="h-64 w-full" /> : <OidcForm c={c} />}
    </SettingsSection>
  );
}

function OidcForm({ c }: { c: OidcConfigDTO }) {
  const t = useTranslations('securityP8.oidc');
  const tm = useTranslations('securityP8.mfa');
  const tr = useTranslations('settingsL.identity');
  const qc = useQueryClient();
  const form = useZodForm(oidcSchema, { defaultValues: valuesOf(c) });
  useEffect(() => { if (!form.formState.isDirty) form.reset(valuesOf(c)); }, [c]); // eslint-disable-line react-hooks/exhaustive-deps
  const v = form.watch();
  const set = <K extends keyof OidcValues>(k: K, val: OidcValues[K]) => form.setValue(k, val as never, { shouldDirty: true });
  const save = useMutation({
    mutationFn: (f: z.output<typeof oidcSchema>) => api.put<OidcConfigDTO>('/sso/oidc/config', {
      ...f, emailDomains: parseDomains(f.emailDomains), clientSecret: f.clientSecret ? f.clientSecret : undefined,
    }),
    onSuccess: (r) => { qc.setQueryData(['identity', 'oidc'], r); form.reset(valuesOf(r)); toast.success(t('saved')); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Form form={form} onSubmit={(f) => save.mutateAsync(f).catch(() => undefined)}>
      <Card className="space-y-5 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField form={form} name="issuer" label={t('issuer')} hint={t('issuerHint')}>
            {(f) => <Input type="url" inputMode="url" placeholder="https://login.example.com" {...f} />}
          </FormField>
          <FormField form={form} name="discoveryUrl" label={t('discoveryUrl')} hint={t('discoveryHint')}>
            {(f) => <Input type="url" inputMode="url" {...f} />}
          </FormField>
          <FormField form={form} name="clientId" label={t('clientId')}>
            {(f) => <Input autoComplete="off" {...f} />}
          </FormField>
          <FormField form={form} name="clientSecret" label={t('clientSecret')} hint={c.hasClientSecret ? t('secretStored') : t('secretHint')}>
            {(f) => <Input type="password" autoComplete="off" {...f} />}
          </FormField>
          <FormField form={form} name="emailDomains" label={t('domains')} hint={t('domainsHint')}>
            {(f) => <Input placeholder="example.com" {...f} />}
          </FormField>
          <FormField form={form} name="scopes" label={t('scopes')}>
            {(f) => <Input {...f} />}
          </FormField>
          <FormField form={form} name="defaultRole" label={t('defaultRole')}>
            {(f) => <Select {...f}>{(['member', 'viewer', 'admin'] as const).map((r) => <option key={r} value={r}>{tr(`roles.${r}`)}</option>)}</Select>}
          </FormField>
        </div>
        <div className="rounded-md border border-border bg-surface-2 p-3 text-ui">
          <div className="text-2xs font-medium uppercase tracking-wide text-fg-subtle">{t('redirectUri')}</div>
          <div className="mt-1 flex items-center gap-2">
            <code className="break-all font-mono text-xs">{c.redirectUri}</code>
            <Button type="button" variant="ghost" size="icon" aria-label={t('copy')} onClick={() => void copyText(c.redirectUri, t('copied'), tm('copyFailed'))}><Copy className="h-4 w-4" /></Button>
          </div>
        </div>
        <div className="space-y-4">
          <Toggle id="oidc-enabled" title={t('enabled')} description={t('enabledHint')} checked={v.enabled} onChange={(x) => set('enabled', x)} />
          <Toggle id="oidc-enforced" title={t('enforced')} description={t('enforcedHint')} checked={v.enforced} onChange={(x) => set('enforced', x)} />
          <Toggle id="oidc-jit" title={t('jit')} description={t('jitHint')} checked={v.jitProvisioning} onChange={(x) => set('jitProvisioning', x)} />
        </div>
        <FormRootError form={form} />
        <div className="flex flex-wrap gap-2">
          <SubmitButton form={form} disabled={!form.formState.isDirty}>{t('save')}</SubmitButton>
          <Button type="button" variant="secondary" disabled={!c.clientId} onClick={() => window.open(c.testUrl, '_blank', 'noopener')}><FlaskConical className="h-4 w-4" /> {t('test')}</Button>
        </div>
      </Card>
    </Form>
  );
}

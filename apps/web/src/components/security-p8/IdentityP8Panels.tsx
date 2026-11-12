'use client';
// Phase 8 — S: admin panels shown in Settings → Identity: the workspace MFA requirement (with each member's status and a
// reset for lost devices) and OpenID Connect sign-in alongside SAML.
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, FlaskConical, ShieldCheck } from 'lucide-react';
import type { AuthPolicyDTO, OidcConfigDTO, UpsertOidcConfigInput } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Card, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';
import { copyText } from './MfaParts';

const th = 'px-4 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-fg-subtle';
const td = 'px-4 py-2.5 align-middle text-[13px]';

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
    onSuccess: (r) => { qc.setQueryData(['security', 'auth-policy'], r); toast.success(t('saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const reset = useMutation({
    mutationFn: (userId: string) => api.del(`/security/auth-policy/mfa/${userId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['security', 'auth-policy'] }); toast.success(t('resetDone')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const p = policy.data;
  const withoutMfa = p ? p.members.filter((m) => !m.mfaEnabled && !m.ssoOnly).length : 0;
  return (
    <section>
      <SectionHeading title={t('title')} description={t('description')} />
      {!p ? <Skeleton className="h-40 w-full" /> : (
        <Card className="overflow-hidden">
          <div className="p-5">
            <Toggle id="require-mfa" title={t('requireMfa')} description={t('requireMfaHint')} checked={p.requireMfa} onChange={(v) => save.mutate(v)} />
            {p.requireMfa && withoutMfa > 0 && <p className="mt-3 text-xs text-caution">{t('pending', { count: withoutMfa })}</p>}
          </div>
          <table className="w-full border-t border-border">
            <thead><tr><th className={th}>{t('member')}</th><th className={th}>{t('role')}</th><th className={th}>{t('status')}</th><th className={th} /></tr></thead>
            <tbody>
              {p.members.map((m) => (
                <tr key={m.userId} className="border-t border-border">
                  <td className={td}><div className="font-medium">{m.name}</div><div className="text-xs text-fg-subtle">{m.email}</div></td>
                  <td className={`${td} capitalize`}>{m.role}</td>
                  <td className={td}>
                    {m.ssoOnly ? <Badge>{t('sso')}</Badge> : m.mfaEnabled ? <Badge tone="positive"><ShieldCheck className="h-3 w-3" /> {t('on')}</Badge> : <Badge tone={p.requireMfa ? 'caution' : 'neutral'}>{t('off')}</Badge>}
                  </td>
                  <td className={`${td} text-right`}>
                    {m.mfaEnabled && m.userId !== me.data?.user.id && (m.role !== 'owner' || me.data?.role === 'owner') && (
                      <Button size="sm" variant="ghost" loading={reset.isPending && reset.variables === m.userId}
                        onClick={() => { if (window.confirm(t('resetConfirm', { name: m.name }))) reset.mutate(m.userId); }}>
                        {t('reset')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </section>
  );
}

type OidcForm = Omit<UpsertOidcConfigInput, 'emailDomains' | 'clientSecret'> & { emailDomains: string; clientSecret: string };
const formOf = (c: OidcConfigDTO): OidcForm => ({
  enabled: c.enabled, enforced: c.enforced, issuer: c.issuer, discoveryUrl: c.discoveryUrl, clientId: c.clientId, clientSecret: '',
  scopes: c.scopes, emailDomains: c.emailDomains.join(', '), jitProvisioning: c.jitProvisioning, defaultRole: c.defaultRole,
});
const parseDomains = (s: string) => s.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);

export function OidcPanel() {
  const t = useTranslations('securityP8.oidc');
  const qc = useQueryClient();
  const config = useQuery({ queryKey: ['identity', 'oidc'], queryFn: () => api.get<OidcConfigDTO>('/sso/oidc/config') });
  const [form, setForm] = useState<OidcForm | null>(null);
  useEffect(() => { if (config.data) setForm(formOf(config.data)); }, [config.data]);
  const dirty = useMemo(() => !!form && !!config.data && JSON.stringify(form) !== JSON.stringify(formOf(config.data)), [form, config.data]);
  const set = <K extends keyof OidcForm>(k: K, v: OidcForm[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const save = useMutation({
    mutationFn: (f: OidcForm) => api.put<OidcConfigDTO>('/sso/oidc/config', {
      ...f, emailDomains: parseDomains(f.emailDomains), clientSecret: f.clientSecret ? f.clientSecret : undefined,
    }),
    onSuccess: (r) => { qc.setQueryData(['identity', 'oidc'], r); toast.success(t('saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const c = config.data;
  return (
    <section>
      <SectionHeading title={t('title')} description={t('description')} actions={c?.enabled ? <Badge tone="positive">{t('on')}</Badge> : undefined} />
      {!form || !c ? <Skeleton className="h-64 w-full" /> : (
        <Card className="space-y-5 p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('issuer')} htmlFor="oidc-issuer" hint={t('issuerHint')}>
              <Input id="oidc-issuer" value={form.issuer} placeholder="https://login.example.com" onChange={(e) => set('issuer', e.target.value)} />
            </Field>
            <Field label={t('discoveryUrl')} htmlFor="oidc-discovery" hint={t('discoveryHint')}>
              <Input id="oidc-discovery" value={form.discoveryUrl} onChange={(e) => set('discoveryUrl', e.target.value)} />
            </Field>
            <Field label={t('clientId')} htmlFor="oidc-client">
              <Input id="oidc-client" value={form.clientId} onChange={(e) => set('clientId', e.target.value)} />
            </Field>
            <Field label={t('clientSecret')} htmlFor="oidc-secret" hint={c.hasClientSecret ? t('secretStored') : t('secretHint')}>
              <Input id="oidc-secret" type="password" autoComplete="off" value={form.clientSecret} onChange={(e) => set('clientSecret', e.target.value)} />
            </Field>
            <Field label={t('domains')} htmlFor="oidc-domains" hint={t('domainsHint')}>
              <Input id="oidc-domains" value={form.emailDomains} placeholder="example.com" onChange={(e) => set('emailDomains', e.target.value)} />
            </Field>
            <Field label={t('scopes')} htmlFor="oidc-scopes">
              <Input id="oidc-scopes" value={form.scopes} onChange={(e) => set('scopes', e.target.value)} />
            </Field>
            <Field label={t('defaultRole')} htmlFor="oidc-role">
              <Select id="oidc-role" value={form.defaultRole} onChange={(e) => set('defaultRole', e.target.value as OidcForm['defaultRole'])}>
                <option value="member">Member</option><option value="viewer">Viewer</option><option value="admin">Admin</option>
              </Select>
            </Field>
          </div>
          <div className="rounded-md border border-border bg-surface-2 p-3 text-[13px]">
            <div className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{t('redirectUri')}</div>
            <div className="mt-1 flex items-center gap-2">
              <code className="break-all font-mono text-xs">{c.redirectUri}</code>
              <Button type="button" variant="ghost" size="icon" aria-label={t('copy')} onClick={() => void copyText(c.redirectUri, t('copied'))}><Copy className="h-4 w-4" /></Button>
            </div>
          </div>
          <div className="space-y-4">
            <Toggle id="oidc-enabled" title={t('enabled')} description={t('enabledHint')} checked={form.enabled} onChange={(v) => set('enabled', v)} />
            <Toggle id="oidc-enforced" title={t('enforced')} description={t('enforcedHint')} checked={form.enforced} onChange={(v) => set('enforced', v)} />
            <Toggle id="oidc-jit" title={t('jit')} description={t('jitHint')} checked={form.jitProvisioning} onChange={(v) => set('jitProvisioning', v)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button loading={save.isPending} disabled={!dirty} onClick={() => save.mutate(form)}>{t('save')}</Button>
            <Button variant="outline" disabled={!c.clientId} onClick={() => window.open(c.testUrl, '_blank', 'noopener')}><FlaskConical className="h-4 w-4" /> {t('test')}</Button>
          </div>
        </Card>
      )}
    </section>
  );
}

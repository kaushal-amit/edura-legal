'use client';
// Phase 2 — owned by the Identity agent (SSO + SCIM).
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check, Copy, ExternalLink, FlaskConical, KeyRound, Plus, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import {
  IDENTITY_PROVISION_ROLES,
  type IdentityProvisionRole, type ScimTokenCreatedDTO, type ScimTokenDTO, type SsoConfigDTO, type UpsertSsoConfigInput,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Switch, Textarea, Tooltip } from '@/components/ui';
import { SectionHeading } from './ProfileMemory';
import { MfaPolicyPanel, OidcPanel } from '@/components/security-p8/IdentityP8Panels'; // Phase 8 — S

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const th = 'px-4 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-fg-subtle';
const td = 'px-4 py-2.5 align-middle text-[13px]';

async function copy(text: string, what: string, ti: ReturnType<typeof useTranslations>) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(ti('copied', { what }));
  } catch {
    toast.error(ti('copyFailed'));
  }
}

function CopyField({ label, value, id, hint }: { label: string; value: string; id: string; hint?: string }) {
  const ti = useTranslations('settingsL.identity');
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <div className="flex gap-2">
        <Input id={id} readOnly value={value} className="h-9 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Tooltip content={ti('copyLower', { label: label.toLowerCase() })}>
          <Button type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0" aria-label={ti('copyLabel', { label })} onClick={() => copy(value, label, ti)}>
            <Copy className="h-4 w-4" />
          </Button>
        </Tooltip>
      </div>
    </Field>
  );
}

function ToggleRow({ id, title, description, checked, onChange, disabled }: {
  id: string; title: string; description: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <label htmlFor={id} className="text-sm font-medium">{title}</label>
        <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{description}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}

type Form = Omit<UpsertSsoConfigInput, 'emailDomains'> & { emailDomains: string };

function formFrom(c: SsoConfigDTO): Form {
  return {
    enabled: c.enabled, enforced: c.enforced, idpEntityId: c.idpEntityId, idpSsoUrl: c.idpSsoUrl, idpCertPem: c.idpCertPem,
    emailDomains: c.emailDomains.join(', '), jitProvisioning: c.jitProvisioning, defaultRole: c.defaultRole,
  };
}
const parseDomains = (s: string) => s.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);

// ── SAML SSO ───────────────────────────────────────────
function SsoSettings() {
  const ti = useTranslations('settingsL.identity');
  const qc = useQueryClient();
  const config = useQuery({ queryKey: ['identity', 'sso'], queryFn: () => api.get<SsoConfigDTO>('/sso/config') });
  const [form, setForm] = useState<Form | null>(null);
  useEffect(() => { if (config.data) setForm(formFrom(config.data)); }, [config.data]);

  const dirty = useMemo(() => !!form && !!config.data && JSON.stringify(form) !== JSON.stringify(formFrom(config.data)), [form, config.data]);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const save = useMutation({
    mutationFn: (f: Form) => api.put<SsoConfigDTO>('/sso/config', { ...f, emailDomains: parseDomains(f.emailDomains) }),
    onSuccess: (data) => { qc.setQueryData(['identity', 'sso'], data); setForm(formFrom(data)); toast.success(ti('ssoSaved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (config.isLoading || (!form && !config.isError)) return <Skeleton className="h-96 rounded-lg" />;
  if (config.isError || !config.data || !form) {
    return <EmptyState title={ti('ssoLoadError')} description={errorMessage(config.error)} action={<Button variant="outline" onClick={() => config.refetch()}>{ti('retry')}</Button>} />;
  }
  const c = config.data;
  const configured = !!(c.idpEntityId && c.idpSsoUrl && c.idpCertPem);

  return (
    <section>
      <SectionHeading
        title={ti('samlTitle')}
        description={ti('samlDescription')}
        actions={c.enabled ? <Badge tone="positive"><ShieldCheck className="h-3 w-3" /> {ti('enabled')}</Badge> : <Badge>{ti('off')}</Badge>}
      />

      <Card className="mb-4 p-4">
        <h3 className="mb-3 text-sm font-medium">{ti('spTitle')}</h3>
        <div className="grid gap-3 lg:grid-cols-2">
          <CopyField id="sp-entity" label={ti('entityIdLabel')} value={c.sp.entityId} />
          <CopyField id="sp-acs" label={ti('acsLabel')} value={c.sp.acsUrl} hint={ti('acsHint')} />
          <CopyField id="sp-metadata" label={ti('metadataLabel')} value={c.sp.metadataUrl} />
          <Field label={ti('nameIdLabel')} hint={ti('nameIdHint')}>
            <Input readOnly value="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress" className="h-9 font-mono text-xs" />
          </Field>
        </div>
        <a href={c.sp.metadataUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-2 hover:underline">
          {ti('openMetadata')} <ExternalLink className="h-3 w-3" />
        </a>
      </Card>

      <Card className="p-4">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => { e.preventDefault(); save.mutate(form); }}
          noValidate
        >
          <h3 className="text-sm font-medium">{ti('idpTitle')}</h3>
          <div className="grid gap-3 lg:grid-cols-2">
            <Field label={ti('idpEntityLabel')} htmlFor="idp-entity">
              <Input id="idp-entity" value={form.idpEntityId} onChange={(e) => set('idpEntityId', e.target.value)} placeholder="http://www.okta.com/exk…" />
            </Field>
            <Field label={ti('idpSsoLabel')} htmlFor="idp-sso">
              <Input id="idp-sso" type="url" value={form.idpSsoUrl} onChange={(e) => set('idpSsoUrl', e.target.value)} placeholder="https://firm.okta.com/app/…/sso/saml" />
            </Field>
          </div>
          <Field
            label={ti('certLabel')}
            htmlFor="idp-cert"
            hint={c.certificate
              ? <span className={c.certificate.expired ? 'text-negative' : undefined}>
                  {c.certificate.subject} · {ti('certExpires', { date: fmtDate(c.certificate.validTo) })}{c.certificate.expired ? ` ${ti('certExpiredSuffix')}` : ''} · SHA-256 {c.certificate.fingerprint256.slice(0, 23)}…
                </span>
              : ti('certHint')}
          >
            <Textarea id="idp-cert" value={form.idpCertPem} onChange={(e) => set('idpCertPem', e.target.value)} rows={5} spellCheck={false} className="font-mono text-xs" placeholder="-----BEGIN CERTIFICATE-----" />
          </Field>
          <Field label={ti('domainsLabel')} htmlFor="idp-domains" hint={ti('domainsHint')}>
            <Input id="idp-domains" value={form.emailDomains} onChange={(e) => set('emailDomains', e.target.value)} placeholder="firm.com, firm.co.uk" />
          </Field>

          <div className="flex flex-col gap-4 border-t border-border pt-4">
            <ToggleRow id="sso-enabled" title={ti('enableSsoTitle')} description={ti('enableSsoDescription')} checked={form.enabled}
              onChange={(v) => setForm((f) => (f ? { ...f, enabled: v, enforced: v ? f.enforced : false } : f))} />
            <ToggleRow id="sso-jit" title={ti('jitTitle')} description={ti('jitDescription')} checked={form.jitProvisioning} onChange={(v) => set('jitProvisioning', v)} />
            <div className="flex items-start justify-between gap-4">
              <div>
                <label htmlFor="sso-role" className="text-sm font-medium">{ti('defaultRole')}</label>
                <p className="mt-0.5 text-xs text-fg-muted">{ti('defaultRoleHint')}</p>
              </div>
              <Select id="sso-role" value={form.defaultRole} onChange={(e) => set('defaultRole', e.target.value as IdentityProvisionRole)} className="w-32">
                {IDENTITY_PROVISION_ROLES.map((r) => <option key={r} value={r}>{ti(`roles.${r}`)}</option>)}
              </Select>
            </div>
            <ToggleRow id="sso-enforced" title={ti('requireTitle')} description={ti('requireDescription')} checked={form.enforced} onChange={(v) => set('enforced', v)} disabled={!form.enabled} />
            {form.enforced && (
              <p className="flex items-start gap-2 rounded-md bg-caution-soft px-3 py-2 text-xs text-fg">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {ti('requireWarning')}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            <Tooltip content={dirty ? ti('testSaveFirst') : configured ? ti('testOpens') : ti('testSaveIdp')}>
              <span>
                <Button type="button" variant="outline" disabled={!configured || dirty} onClick={() => window.open(c.sp.testUrl, '_blank', 'noopener,noreferrer')}>
                  <FlaskConical className="h-4 w-4" /> {ti('testSignIn')}
                </Button>
              </span>
            </Tooltip>
            <Button type="button" variant="ghost" disabled={!dirty || save.isPending} onClick={() => setForm(formFrom(c))}>{ti('discard')}</Button>
            <Button type="submit" loading={save.isPending} disabled={!dirty}>{ti('saveSso')}</Button>
          </div>
        </form>
      </Card>
    </section>
  );
}

// ── SCIM ───────────────────────────────────────────────
function ScimSettings({ baseUrl }: { baseUrl: string | undefined }) {
  const ti = useTranslations('settingsL.identity');
  const qc = useQueryClient();
  const tokens = useQuery({ queryKey: ['identity', 'scim-tokens'], queryFn: () => api.get<ScimTokenDTO[]>('/scim/tokens') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['identity', 'scim-tokens'] });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<ScimTokenCreatedDTO | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<ScimTokenDTO | null>(null);

  const create = useMutation({
    mutationFn: () => api.post<ScimTokenCreatedDTO>('/scim/tokens', { name: name.trim() }),
    onSuccess: (tk) => { setCreated(tk); setCreating(false); setName(''); setCopied(false); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/scim/tokens/${id}`),
    onSuccess: () => { toast.success(ti('tokenRevoked')); setRevoking(null); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <section>
      <SectionHeading
        title={ti('scimTitle')}
        description={ti('scimDescription')}
        actions={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> {ti('newToken')}</Button>}
      />
      {baseUrl && (
        <Card className="mb-4 p-4">
          <CopyField id="scim-base" label={ti('scimBaseLabel')} value={baseUrl} hint={ti('scimBaseHint')} />
        </Card>
      )}

      {tokens.isLoading && <Skeleton className="h-28 rounded-lg" />}
      {tokens.isError && <EmptyState title={ti('tokensLoadError')} description={errorMessage(tokens.error)} action={<Button variant="outline" onClick={() => tokens.refetch()}>{ti('retry')}</Button>} />}
      {tokens.data && tokens.data.length === 0 && (
        <EmptyState icon={<KeyRound className="h-5 w-5" />} title={ti('noTokensTitle')} description={ti('noTokensDescription')} />
      )}
      {tokens.data && tokens.data.length > 0 && (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[620px]">
            <thead className="border-b border-border bg-surface-2/60">
              <tr><th className={th}>{ti('colName')}</th><th className={th}>{ti('colCreated')}</th><th className={th}>{ti('colLastUsed')}</th><th className={th}>{ti('colStatus')}</th><th className={th}><span className="sr-only">{ti('colActions')}</span></th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {tokens.data.map((tk) => (
                <tr key={tk.id}>
                  <td className={td}>
                    <div className="font-medium">{tk.name}</div>
                    {tk.createdBy && <div className="text-xs text-fg-subtle">{ti('byName', { name: tk.createdBy.name })}</div>}
                  </td>
                  <td className={`${td} whitespace-nowrap text-fg-muted`}>{fmtDate(tk.createdAt)}</td>
                  <td className={`${td} whitespace-nowrap text-fg-muted`}>{tk.lastUsedAt ? fmtDateTime(tk.lastUsedAt) : ti('never')}</td>
                  <td className={td}>{tk.revokedAt ? <Badge tone="negative">{ti('revokedBadge')}</Badge> : <Badge tone="positive">{ti('active')}</Badge>}</td>
                  <td className={`${td} text-right`}>
                    {!tk.revokedAt && (
                      <Button variant="ghost" size="sm" onClick={() => setRevoking(tk)}><Trash2 className="h-3.5 w-3.5" /> {ti('revoke')}</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {creating && (
        <Dialog open onOpenChange={(o) => !o && setCreating(false)}>
          <DialogContent title={ti('newTokenTitle')} description={ti('newTokenDescription')} className="w-[min(440px,calc(100vw-32px))]">
            <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }} className="flex flex-col gap-4">
              <Field label={ti('nameLabel')} htmlFor="scim-name">
                <Input id="scim-name" autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={ti('namePlaceholder')} />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setCreating(false)}>{ti('cancel')}</Button>
                <Button type="submit" loading={create.isPending} disabled={!name.trim()}>{ti('createToken')}</Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {created && (
        <Dialog open onOpenChange={(o) => { if (!o) setCreated(null); }}>
          <DialogContent title={ti('copyTokenTitle')} description={ti('copyTokenDescription')} className="w-[min(520px,calc(100vw-32px))]">
            <div className="flex flex-col gap-4">
              <div className="flex gap-2">
                <Input readOnly value={created.token} aria-label={ti('scimTokenAria')} className="h-9 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
                <Button type="button" variant="outline" className="h-9 shrink-0" onClick={async () => { await copy(created.token, ti('tokenWhat'), ti); setCopied(true); }}>
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {ti('copy')}
                </Button>
              </div>
              <div className="flex justify-end">
                <Button onClick={() => setCreated(null)}>{ti('done')}</Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {revoking && (
        <Dialog open onOpenChange={(o) => !o && setRevoking(null)}>
          <DialogContent title={ti('revokeTitle')} description={ti('revokeDescription', { name: revoking.name })} className="w-[min(440px,calc(100vw-32px))]">
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRevoking(null)}>{ti('cancel')}</Button>
              <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(revoking.id)}>{ti('revoke')}</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

export function IdentitySection() {
  const ti = useTranslations('settingsL.identity');
  const me = useMe();
  const config = useQuery({
    queryKey: ['identity', 'sso'],
    queryFn: () => api.get<SsoConfigDTO>('/sso/config'),
    enabled: me.data?.role === 'owner' || me.data?.role === 'admin',
  });
  if (me.data && me.data.role !== 'owner' && me.data.role !== 'admin') {
    return <EmptyState title={ti('adminsOnlyTitle')} description={ti('adminsOnlyDescription')} />;
  }
  return (
    <div className="flex flex-col gap-10">
      <SsoSettings />
      {/* Phase 8 — S: OIDC alongside SAML, and the workspace MFA requirement. */}
      <OidcPanel />
      <MfaPolicyPanel />
      <ScimSettings baseUrl={config.data?.scimBaseUrl} />
    </div>
  );
}

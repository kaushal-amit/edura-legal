'use client';
// Phase 2 — owned by the Identity agent (SSO + SCIM).
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, Copy, ExternalLink, FlaskConical, KeyRound, Plus, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import {
  IDENTITY_PROVISION_ROLES,
  type IdentityProvisionRole, type ScimTokenCreatedDTO, type ScimTokenDTO, type SsoConfigDTO, type UpsertSsoConfigInput,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Switch, Textarea, Tooltip } from '@/components/ui';
import { SectionHeading } from './ProfileMemory';

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const th = 'px-4 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-fg-subtle';
const td = 'px-4 py-2.5 align-middle text-[13px]';
const ROLE_LABEL: Record<IdentityProvisionRole, string> = { admin: 'Admin', member: 'Member', viewer: 'Viewer' };

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error('Could not copy to the clipboard');
  }
}

function CopyField({ label, value, id, hint }: { label: string; value: string; id: string; hint?: string }) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <div className="flex gap-2">
        <Input id={id} readOnly value={value} className="h-9 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Tooltip content={`Copy ${label.toLowerCase()}`}>
          <Button type="button" variant="outline" size="icon" className="h-9 w-9 shrink-0" aria-label={`Copy ${label}`} onClick={() => copy(value, label)}>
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
  const qc = useQueryClient();
  const config = useQuery({ queryKey: ['identity', 'sso'], queryFn: () => api.get<SsoConfigDTO>('/sso/config') });
  const [form, setForm] = useState<Form | null>(null);
  useEffect(() => { if (config.data) setForm(formFrom(config.data)); }, [config.data]);

  const dirty = useMemo(() => !!form && !!config.data && JSON.stringify(form) !== JSON.stringify(formFrom(config.data)), [form, config.data]);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  const save = useMutation({
    mutationFn: (f: Form) => api.put<SsoConfigDTO>('/sso/config', { ...f, emailDomains: parseDomains(f.emailDomains) }),
    onSuccess: (data) => { qc.setQueryData(['identity', 'sso'], data); setForm(formFrom(data)); toast.success('SSO settings saved'); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (config.isLoading || (!form && !config.isError)) return <Skeleton className="h-96 rounded-lg" />;
  if (config.isError || !config.data || !form) {
    return <EmptyState title="SSO settings could not be loaded" description={errorMessage(config.error)} action={<Button variant="outline" onClick={() => config.refetch()}>Retry</Button>} />;
  }
  const c = config.data;
  const configured = !!(c.idpEntityId && c.idpSsoUrl && c.idpCertPem);

  return (
    <section>
      <SectionHeading
        title="SAML single sign-on"
        description="Let people sign in through your identity provider (Okta, Microsoft Entra ID, Google Workspace…). Configure the service provider details below in your IdP, then paste its details here."
        actions={c.enabled ? <Badge tone="positive"><ShieldCheck className="h-3 w-3" /> Enabled</Badge> : <Badge>Off</Badge>}
      />

      <Card className="mb-4 p-4">
        <h3 className="mb-3 text-sm font-medium">Service provider (give these to your IdP)</h3>
        <div className="grid gap-3 lg:grid-cols-2">
          <CopyField id="sp-entity" label="Entity ID (Audience URI)" value={c.sp.entityId} />
          <CopyField id="sp-acs" label="ACS URL (Single sign-on URL)" value={c.sp.acsUrl} hint="HTTP-POST binding" />
          <CopyField id="sp-metadata" label="Metadata URL" value={c.sp.metadataUrl} />
          <Field label="NameID" hint="Email address; an email attribute also works.">
            <Input readOnly value="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress" className="h-9 font-mono text-xs" />
          </Field>
        </div>
        <a href={c.sp.metadataUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-2 hover:underline">
          Open SP metadata XML <ExternalLink className="h-3 w-3" />
        </a>
      </Card>

      <Card className="p-4">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => { e.preventDefault(); save.mutate(form); }}
          noValidate
        >
          <h3 className="text-sm font-medium">Identity provider</h3>
          <div className="grid gap-3 lg:grid-cols-2">
            <Field label="IdP entity ID (Issuer)" htmlFor="idp-entity">
              <Input id="idp-entity" value={form.idpEntityId} onChange={(e) => set('idpEntityId', e.target.value)} placeholder="http://www.okta.com/exk…" />
            </Field>
            <Field label="IdP SSO URL" htmlFor="idp-sso">
              <Input id="idp-sso" type="url" value={form.idpSsoUrl} onChange={(e) => set('idpSsoUrl', e.target.value)} placeholder="https://firm.okta.com/app/…/sso/saml" />
            </Field>
          </div>
          <Field
            label="IdP signing certificate (X.509)"
            htmlFor="idp-cert"
            hint={c.certificate
              ? <span className={c.certificate.expired ? 'text-negative' : undefined}>
                  {c.certificate.subject} · expires {fmtDate(c.certificate.validTo)}{c.certificate.expired ? ' (expired)' : ''} · SHA-256 {c.certificate.fingerprint256.slice(0, 23)}…
                </span>
              : 'PEM (-----BEGIN CERTIFICATE-----) or base64. Never paste a private key.'}
          >
            <Textarea id="idp-cert" value={form.idpCertPem} onChange={(e) => set('idpCertPem', e.target.value)} rows={5} spellCheck={false} className="font-mono text-xs" placeholder="-----BEGIN CERTIFICATE-----" />
          </Field>
          <Field label="Email domains" htmlFor="idp-domains" hint="Comma separated. People with these domains are sent to SSO from the sign-in page.">
            <Input id="idp-domains" value={form.emailDomains} onChange={(e) => set('emailDomains', e.target.value)} placeholder="firm.com, firm.co.uk" />
          </Field>

          <div className="flex flex-col gap-4 border-t border-border pt-4">
            <ToggleRow id="sso-enabled" title="Enable SSO" description="Allow sign-in through this identity provider." checked={form.enabled}
              onChange={(v) => setForm((f) => (f ? { ...f, enabled: v, enforced: v ? f.enforced : false } : f))} />
            <ToggleRow id="sso-jit" title="Just-in-time provisioning" description="Create accounts and memberships on first SSO sign-in. When off, people must be provisioned first (SCIM or invitation)." checked={form.jitProvisioning} onChange={(v) => set('jitProvisioning', v)} />
            <div className="flex items-start justify-between gap-4">
              <div>
                <label htmlFor="sso-role" className="text-sm font-medium">Default role</label>
                <p className="mt-0.5 text-xs text-fg-muted">Role for people added by SSO or SCIM.</p>
              </div>
              <Select id="sso-role" value={form.defaultRole} onChange={(e) => set('defaultRole', e.target.value as IdentityProvisionRole)} className="w-32">
                {IDENTITY_PROVISION_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </Select>
            </div>
            <ToggleRow id="sso-enforced" title="Require SSO" description="Refuse password sign-in for members with these email domains. Workspace owners can still use their password (break-glass)." checked={form.enforced} onChange={(v) => set('enforced', v)} disabled={!form.enabled} />
            {form.enforced && (
              <p className="flex items-start gap-2 rounded-md bg-caution-soft px-3 py-2 text-xs text-fg">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                Run a test sign-in before requiring SSO. Members on these domains will no longer be able to use passwords.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            <Tooltip content={dirty ? 'Save your changes first' : configured ? 'Opens your IdP in a new tab; nobody is signed in' : 'Save the IdP details first'}>
              <span>
                <Button type="button" variant="outline" disabled={!configured || dirty} onClick={() => window.open(c.sp.testUrl, '_blank', 'noopener,noreferrer')}>
                  <FlaskConical className="h-4 w-4" /> Test sign-in
                </Button>
              </span>
            </Tooltip>
            <Button type="button" variant="ghost" disabled={!dirty || save.isPending} onClick={() => setForm(formFrom(c))}>Discard</Button>
            <Button type="submit" loading={save.isPending} disabled={!dirty}>Save SSO settings</Button>
          </div>
        </form>
      </Card>
    </section>
  );
}

// ── SCIM ───────────────────────────────────────────────
function ScimSettings({ baseUrl }: { baseUrl: string | undefined }) {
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
    onSuccess: (t) => { setCreated(t); setCreating(false); setName(''); setCopied(false); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/scim/tokens/${id}`),
    onSuccess: () => { toast.success('Token revoked'); setRevoking(null); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <section>
      <SectionHeading
        title="SCIM provisioning"
        description="Your IdP can create, update and deactivate members and groups automatically. Deactivated people are signed out at once."
        actions={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New token</Button>}
      />
      {baseUrl && (
        <Card className="mb-4 p-4">
          <CopyField id="scim-base" label="SCIM base URL" value={baseUrl} hint="Authentication: HTTP header, Bearer token" />
        </Card>
      )}

      {tokens.isLoading && <Skeleton className="h-28 rounded-lg" />}
      {tokens.isError && <EmptyState title="Tokens could not be loaded" description={errorMessage(tokens.error)} action={<Button variant="outline" onClick={() => tokens.refetch()}>Retry</Button>} />}
      {tokens.data && tokens.data.length === 0 && (
        <EmptyState icon={<KeyRound className="h-5 w-5" />} title="No SCIM tokens" description="Create a token and paste it into your identity provider’s provisioning settings." />
      )}
      {tokens.data && tokens.data.length > 0 && (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[620px]">
            <thead className="border-b border-border bg-surface-2/60">
              <tr><th className={th}>Name</th><th className={th}>Created</th><th className={th}>Last used</th><th className={th}>Status</th><th className={th}><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {tokens.data.map((t) => (
                <tr key={t.id}>
                  <td className={td}>
                    <div className="font-medium">{t.name}</div>
                    {t.createdBy && <div className="text-xs text-fg-subtle">by {t.createdBy.name}</div>}
                  </td>
                  <td className={`${td} whitespace-nowrap text-fg-muted`}>{fmtDate(t.createdAt)}</td>
                  <td className={`${td} whitespace-nowrap text-fg-muted`}>{t.lastUsedAt ? fmtDateTime(t.lastUsedAt) : 'Never'}</td>
                  <td className={td}>{t.revokedAt ? <Badge tone="negative">Revoked</Badge> : <Badge tone="positive">Active</Badge>}</td>
                  <td className={`${td} text-right`}>
                    {!t.revokedAt && (
                      <Button variant="ghost" size="sm" onClick={() => setRevoking(t)}><Trash2 className="h-3.5 w-3.5" /> Revoke</Button>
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
          <DialogContent title="New SCIM token" description="Name it after the identity provider that will use it." className="w-[min(440px,calc(100vw-32px))]">
            <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }} className="flex flex-col gap-4">
              <Field label="Name" htmlFor="scim-name">
                <Input id="scim-name" autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Okta provisioning" />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
                <Button type="submit" loading={create.isPending} disabled={!name.trim()}>Create token</Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {created && (
        <Dialog open onOpenChange={(o) => { if (!o) setCreated(null); }}>
          <DialogContent title="Copy your SCIM token" description="This is the only time the token is shown. Store it in your identity provider now." className="w-[min(520px,calc(100vw-32px))]">
            <div className="flex flex-col gap-4">
              <div className="flex gap-2">
                <Input readOnly value={created.token} aria-label="SCIM token" className="h-9 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
                <Button type="button" variant="outline" className="h-9 shrink-0" onClick={async () => { await copy(created.token, 'Token'); setCopied(true); }}>
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} Copy
                </Button>
              </div>
              <div className="flex justify-end">
                <Button onClick={() => setCreated(null)}>Done</Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {revoking && (
        <Dialog open onOpenChange={(o) => !o && setRevoking(null)}>
          <DialogContent title="Revoke token?" description={`“${revoking.name}” stops working immediately. Provisioning from that IdP will fail until you give it a new token.`} className="w-[min(440px,calc(100vw-32px))]">
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRevoking(null)}>Cancel</Button>
              <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(revoking.id)}>Revoke</Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

export function IdentitySection() {
  const me = useMe();
  const config = useQuery({
    queryKey: ['identity', 'sso'],
    queryFn: () => api.get<SsoConfigDTO>('/sso/config'),
    enabled: me.data?.role === 'owner' || me.data?.role === 'admin',
  });
  if (me.data && me.data.role !== 'owner' && me.data.role !== 'admin') {
    return <EmptyState title="Admins only" description="Only workspace owners and admins can manage single sign-on and provisioning." />;
  }
  return (
    <div className="flex flex-col gap-10">
      <SsoSettings />
      <ScimSettings baseUrl={config.data?.scimBaseUrl} />
    </div>
  );
}

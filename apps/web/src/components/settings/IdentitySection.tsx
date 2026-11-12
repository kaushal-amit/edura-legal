'use client';
// Phase 2 — owned by the Identity agent (SSO + SCIM).
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check, Copy, ExternalLink, FlaskConical, KeyRound, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import {
  IDENTITY_PROVISION_ROLES,
  type ScimTokenCreatedDTO, type ScimTokenDTO, type SsoConfigDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { z } from 'zod';
import { Button, Card, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, Select, Skeleton, StatusDot, Switch, Textarea, Tooltip } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { SettingsSection } from '@/components/ui';
import { MfaPolicyPanel, OidcPanel } from '@/components/security-p8/IdentityP8Panels'; // Phase 8 — S

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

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
        <Input id={id} readOnly value={value} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Tooltip content={ti('copyLower', { label: label.toLowerCase() })}>
          <Button type="button" variant="secondary" size="icon" className="shrink-0" aria-label={ti('copyLabel', { label })} onClick={() => copy(value, label, ti)}>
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

const ssoSchema = z.object({
  enabled: z.boolean(),
  enforced: z.boolean(),
  idpEntityId: z.string().trim().max(1024),
  idpSsoUrl: z.string().trim().max(2048).refine((v) => !v || /^https?:\/\/\S+$/i.test(v), { message: 'validation.url' }),
  idpCertPem: z.string().trim().max(20_000),
  emailDomains: z.string().refine((v) => parseDomains(v).length <= 50, { message: 'validation.invalid' }),
  jitProvisioning: z.boolean(),
  defaultRole: z.enum(IDENTITY_PROVISION_ROLES),
});
type SsoValues = z.input<typeof ssoSchema>;
const ssoValues = (c: SsoConfigDTO): SsoValues => ({
  enabled: c.enabled, enforced: c.enforced, idpEntityId: c.idpEntityId, idpSsoUrl: c.idpSsoUrl, idpCertPem: c.idpCertPem,
  emailDomains: c.emailDomains.join(', '), jitProvisioning: c.jitProvisioning, defaultRole: c.defaultRole,
});
const parseDomains = (s: string) => s.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);

// ── SAML SSO ───────────────────────────────────────────
function SsoSettings() {
  const ti = useTranslations('settingsL.identity');
  const config = useQuery({ queryKey: ['identity', 'sso'], queryFn: () => api.get<SsoConfigDTO>('/sso/config') });
  if (config.isError) return <ErrorState title={ti('ssoLoadError')} description={errorMessage(config.error)} onRetry={() => config.refetch()} />;
  if (!config.data) return <Skeleton className="h-96 rounded-lg" />;
  return <SsoForm c={config.data} />;
}

function SsoForm({ c }: { c: SsoConfigDTO }) {
  const ti = useTranslations('settingsL.identity');
  const qc = useQueryClient();
  const form = useZodForm(ssoSchema, { defaultValues: ssoValues(c) });
  useEffect(() => { if (!form.formState.isDirty) form.reset(ssoValues(c)); }, [c]); // eslint-disable-line react-hooks/exhaustive-deps
  const v = form.watch();
  const dirty = form.formState.isDirty;
  const set = <K extends keyof SsoValues>(k: K, val: SsoValues[K]) => form.setValue(k, val as never, { shouldDirty: true, shouldValidate: true });

  const save = useMutation({
    mutationFn: (f: z.output<typeof ssoSchema>) => api.put<SsoConfigDTO>('/sso/config', { ...f, emailDomains: parseDomains(f.emailDomains) }),
    onSuccess: (data) => { qc.setQueryData(['identity', 'sso'], data); form.reset(ssoValues(data)); toast.success(ti('ssoSaved')); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  const configured = !!(c.idpEntityId && c.idpSsoUrl && c.idpCertPem);

  return (
    <SettingsSection
        title={ti('samlTitle')}
        description={ti('samlDescription')}
        actions={c.enabled ? <StatusDot tone="positive" label={ti('enabled')} /> : <StatusDot tone="neutral" label={ti('off')} />}>

      <Card className="p-4">
        <h3 className="mb-3 text-sm font-semibold">{ti('spTitle')}</h3>
        <div className="grid gap-3 lg:grid-cols-2">
          <CopyField id="sp-entity" label={ti('entityIdLabel')} value={c.sp.entityId} />
          <CopyField id="sp-acs" label={ti('acsLabel')} value={c.sp.acsUrl} hint={ti('acsHint')} />
          <CopyField id="sp-metadata" label={ti('metadataLabel')} value={c.sp.metadataUrl} />
          <Field label={ti('nameIdLabel')} hint={ti('nameIdHint')}>
            <Input readOnly value="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress" className="font-mono text-xs" />
          </Field>
        </div>
        <a href={c.sp.metadataUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-2 hover:underline">
          {ti('openMetadata')} <ExternalLink className="h-3 w-3" />
        </a>
      </Card>

      <Card className="p-4">
        <Form form={form} className="flex flex-col gap-4" onSubmit={(f) => save.mutateAsync(f).catch(() => undefined)}>
          <h3 className="text-sm font-semibold">{ti('idpTitle')}</h3>
          <div className="grid gap-3 lg:grid-cols-2">
            <FormField form={form} name="idpEntityId" label={ti('idpEntityLabel')}>
              {(f) => <Input placeholder="http://www.okta.com/exk…" {...f} />}
            </FormField>
            <FormField form={form} name="idpSsoUrl" label={ti('idpSsoLabel')}>
              {(f) => <Input type="url" inputMode="url" placeholder="https://firm.okta.com/app/…/sso/saml" {...f} />}
            </FormField>
          </div>
          <FormField
            form={form} name="idpCertPem" label={ti('certLabel')}
            hint={c.certificate
              ? <span className={c.certificate.expired ? 'text-negative' : undefined}>
                  {c.certificate.subject} · {ti('certExpires', { date: fmtDate(c.certificate.validTo) })}{c.certificate.expired ? ` ${ti('certExpiredSuffix')}` : ''} · SHA-256 {c.certificate.fingerprint256.slice(0, 23)}…
                </span>
              : ti('certHint')}
          >
            {(f) => <Textarea rows={5} spellCheck={false} className="font-mono text-xs" placeholder="-----BEGIN CERTIFICATE-----" {...f} />}
          </FormField>
          <FormField form={form} name="emailDomains" label={ti('domainsLabel')} hint={ti('domainsHint')}>
            {(f) => <Input placeholder="firm.com, firm.co.uk" {...f} />}
          </FormField>

          <div className="flex flex-col gap-4 border-t border-border pt-4">
            <ToggleRow id="sso-enabled" title={ti('enableSsoTitle')} description={ti('enableSsoDescription')} checked={v.enabled}
              onChange={(x) => { set('enabled', x); if (!x) set('enforced', false); }} />
            <ToggleRow id="sso-jit" title={ti('jitTitle')} description={ti('jitDescription')} checked={v.jitProvisioning} onChange={(x) => set('jitProvisioning', x)} />
            <div className="flex items-start justify-between gap-4">
              <div>
                <label htmlFor="sso-role" className="text-sm font-medium">{ti('defaultRole')}</label>
                <p className="mt-0.5 text-xs text-fg-muted">{ti('defaultRoleHint')}</p>
              </div>
              <Select id="sso-role" className="w-32" {...form.register('defaultRole')}>
                {IDENTITY_PROVISION_ROLES.map((r) => <option key={r} value={r}>{ti(`roles.${r}`)}</option>)}
              </Select>
            </div>
            <ToggleRow id="sso-enforced" title={ti('requireTitle')} description={ti('requireDescription')} checked={v.enforced} onChange={(x) => set('enforced', x)} disabled={!v.enabled} />
            {v.enforced && (
              <p className="flex items-start gap-2 rounded-md bg-caution-soft px-3 py-2 text-xs text-fg">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {ti('requireWarning')}
              </p>
            )}
          </div>

          <FormRootError form={form} />
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            <Tooltip content={dirty ? ti('testSaveFirst') : configured ? ti('testOpens') : ti('testSaveIdp')}>
              <span>
                <Button type="button" variant="secondary" disabled={!configured || dirty} onClick={() => window.open(c.sp.testUrl, '_blank', 'noopener,noreferrer')}>
                  <FlaskConical className="h-4 w-4" /> {ti('testSignIn')}
                </Button>
              </span>
            </Tooltip>
            <Button type="button" variant="ghost" disabled={!dirty || save.isPending} onClick={() => form.reset(ssoValues(c))}>{ti('discard')}</Button>
            <SubmitButton form={form} disabled={!dirty}>{ti('saveSso')}</SubmitButton>
          </div>
        </Form>
      </Card>
    </SettingsSection>
  );
}

const tokenSchema = z.object({ name: z.string().trim().min(1).max(120) });

// ── SCIM ───────────────────────────────────────────────
function ScimSettings({ baseUrl }: { baseUrl: string | undefined }) {
  const ti = useTranslations('settingsL.identity');
  const qc = useQueryClient();
  const tokens = useQuery({ queryKey: ['identity', 'scim-tokens'], queryFn: () => api.get<ScimTokenDTO[]>('/scim/tokens') });
  const refresh = () => qc.invalidateQueries({ queryKey: ['identity', 'scim-tokens'] });
  const tokenForm = useZodForm(tokenSchema, { defaultValues: { name: '' } });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<ScimTokenCreatedDTO | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<ScimTokenDTO | null>(null);

  const create = useMutation({
    mutationFn: (v: { name: string }) => api.post<ScimTokenCreatedDTO>('/scim/tokens', v),
    onSuccess: (tk) => { setCreated(tk); setCreating(false); setCopied(false); refresh(); },
    onError: (e) => tokenForm.setError('root', { message: errorMessage(e) }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/scim/tokens/${id}`),
    onSuccess: () => { toast.success(ti('tokenRevoked')); setRevoking(null); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <SettingsSection
        title={ti('scimTitle')}
        description={ti('scimDescription')}
        actions={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> {ti('newToken')}</Button>}>
      {baseUrl && (
        <Card className="p-4">
          <CopyField id="scim-base" label={ti('scimBaseLabel')} value={baseUrl} hint={ti('scimBaseHint')} />
        </Card>
      )}

      {tokens.isLoading && <Skeleton className="h-28 rounded-lg" />}
      {tokens.isError && <ErrorState title={ti('tokensLoadError')} description={errorMessage(tokens.error)} onRetry={() => tokens.refetch()} />}
      {tokens.data && tokens.data.length === 0 && (
        <EmptyState icon={<KeyRound className="h-5 w-5" />} title={ti('noTokensTitle')} description={ti('noTokensDescription')} />
      )}
      {tokens.data && tokens.data.length > 0 && (
        <TableContainer>
          <Table className="min-w-[620px]">
            <TableHeader>
              <TableRow><TableHead>{ti('colName')}</TableHead><TableHead>{ti('colCreated')}</TableHead><TableHead>{ti('colLastUsed')}</TableHead><TableHead>{ti('colStatus')}</TableHead><TableHead><span className="sr-only">{ti('colActions')}</span></TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {tokens.data.map((tk) => (
                <TableRow key={tk.id}>
                  <TableCell>
                    <div className="font-medium">{tk.name}</div>
                    {tk.createdBy && <div className="text-xs text-fg-subtle">{ti('byName', { name: tk.createdBy.name })}</div>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-fg-muted">{fmtDate(tk.createdAt)}</TableCell>
                  <TableCell className="whitespace-nowrap text-fg-muted">{tk.lastUsedAt ? fmtDateTime(tk.lastUsedAt) : ti('never')}</TableCell>
                  <TableCell>{tk.revokedAt ? <StatusDot tone="negative" label={ti('revokedBadge')} /> : <StatusDot tone="positive" label={ti('active')} />}</TableCell>
                  <TableCell className="text-right">
                    {!tk.revokedAt && (
                      <Button variant="ghost" size="sm" onClick={() => setRevoking(tk)}><Trash2 className="h-3.5 w-3.5" /> {ti('revoke')}</Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {creating && (
        <Dialog open onOpenChange={(o) => !o && setCreating(false)}>
          <DialogContent title={ti('newTokenTitle')} description={ti('newTokenDescription')} className="w-[min(440px,calc(100vw-32px))]">
            <Form form={tokenForm} onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)} className="flex flex-col gap-4">
              <FormField form={tokenForm} name="name" label={ti('nameLabel')} required>
                {(f) => <Input autoFocus maxLength={120} placeholder={ti('namePlaceholder')} {...f} />}
              </FormField>
              <FormRootError form={tokenForm} />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" onClick={() => { setCreating(false); tokenForm.reset(); }}>{ti('cancel')}</Button>
                <SubmitButton form={tokenForm}>{ti('createToken')}</SubmitButton>
              </div>
            </Form>
          </DialogContent>
        </Dialog>
      )}

      {created && (
        <Dialog open onOpenChange={(o) => { if (!o) setCreated(null); }}>
          <DialogContent title={ti('copyTokenTitle')} description={ti('copyTokenDescription')} className="w-[min(520px,calc(100vw-32px))]">
            <div className="flex flex-col gap-4">
              <div className="flex gap-2">
                <Input readOnly value={created.token} aria-label={ti('scimTokenAria')} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
                <Button type="button" variant="secondary" className="shrink-0" onClick={async () => { await copy(created.token, ti('tokenWhat'), ti); setCopied(true); }}>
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
            <DialogFooter>
              <Button variant="ghost" onClick={() => setRevoking(null)}>{ti('cancel')}</Button>
              <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(revoking.id)}>{ti('revoke')}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </SettingsSection>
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

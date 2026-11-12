'use client';
// Phase 6 — Settings → API keys (agent P): create (shown once), list, revoke, and the /api/v1 reference.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import {
  ADMIN_ONLY_SCOPES, CreateApiKeySchema, API_KEY_DEFAULT_RATE, API_KEY_MAX_RATE, API_SCOPES, API_SCOPE_LABELS,
  type ApiKeyCreatedDTO, type ApiKeyDTO, type ApiScope, type CreateApiKeyInput,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Input, Select, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { z } from 'zod';
import { ApiReference } from '@/components/developer/ApiReference';
import { SecretOnceDialog, fmtDateTime, fmtRelative } from '@/components/developer/shared';
import { Table, TableBody, TableCell, TableContainer, TableHead, TableHeader, TableRow } from '@/components/ui';
import { DialogFooter, SettingsSection, StatusDot } from '@/components/ui';
import { KeySensitiveToggle, useExportPolicy } from '@/components/p11/ExportPolicyCard'; // Phase 11 — B3

const KEY = ['api-keys'];
const EXPIRY = [
  { label: 'never', days: 0 }, { label: 'days30', days: 30 }, { label: 'days90', days: 90 }, { label: 'year1', days: 365 },
] as const;
const STATUS_TONE = { active: 'positive', expired: 'caution', revoked: 'neutral' } as const;

const keySchema = CreateApiKeySchema.extend({
  rateLimitPerMinute: z.coerce.number().int().min(10).max(API_KEY_MAX_RATE),
  expiresInDays: z.coerce.number().int().min(0).max(730),
});

function NewKeyForm({ isAdmin, onCreated }: { isAdmin: boolean; onCreated: (r: ApiKeyCreatedDTO) => void }) {
  const t = useTranslations('settingsL.apiKeys');
  const tx = useTranslations('p11.exports');
  const qc = useQueryClient();
  const policy = useExportPolicy();
  const form = useZodForm(keySchema, {
    defaultValues: { name: '', scopes: ['files:read', 'assist'] as ApiScope[], rateLimitPerMinute: API_KEY_DEFAULT_RATE, expiresInDays: 0, sensitiveExports: false },
  });
  const create = useMutation({
    mutationFn: (v: z.output<typeof keySchema>) => {
      const { expiresInDays, ...rest } = v;
      const body: CreateApiKeyInput = { ...rest, ...(expiresInDays ? { expiresInDays } : {}) };
      return api.post<ApiKeyCreatedDTO>('/api-keys', body);
    },
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: KEY }); onCreated(r); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Form form={form} onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)} className="flex flex-col gap-4">
      <FormField form={form} name="name" label={t('nameLabel')} hint={t('nameHint')} required>
        {(f) => <Input autoFocus maxLength={100} {...f} />}
      </FormField>
      <FormField form={form} name="scopes" label={t('scopes')}
        render={({ value, setValue, invalid }) => (
          <fieldset aria-invalid={invalid}>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {API_SCOPES.map((s) => {
                const locked = ADMIN_ONLY_SCOPES.includes(s) && !isAdmin;
                return (
                  <label key={s} className={`flex items-start gap-2 rounded-md border border-border px-2.5 py-2 ${locked ? 'opacity-50' : 'cursor-pointer hover:bg-surface-2'}`}>
                    <Checkbox checked={value.includes(s)} disabled={locked} aria-label={s} className="mt-0.5"
                      onCheckedChange={(v) => setValue(v === true ? [...new Set([...value, s])] : value.filter((y) => y !== s))} />
                    <span className="min-w-0">
                      <span className="block font-mono text-xs">{s}</span>
                      <span className="block text-2xs text-fg-muted">{API_SCOPE_LABELS[s]}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField form={form} name="rateLimitPerMinute" label={t('rateLabel')}>
          {(f) => <Input type="number" inputMode="numeric" min={10} max={API_KEY_MAX_RATE} {...f} />}
        </FormField>
        <FormField form={form} name="expiresInDays" label={t('expires')}>
          {(f) => <Select {...f}>{EXPIRY.map((x) => <option key={x.days} value={x.days}>{t(`expiry.${x.label}`)}</option>)}</Select>}
        </FormField>
      </div>
      {isAdmin && policy.data?.canExport && (
        <FormField form={form} name="sensitiveExports" label={tx('key')} hint={tx('keyHint')}
          render={({ value, setValue, id }) => (
            <label htmlFor={id} className="flex cursor-pointer items-center gap-2 text-ui">
              <Checkbox id={id} checked={value === true} onCheckedChange={(v) => setValue(v === true)} />
              {tx('keyGrant')}
            </label>
          )} />
      )}
      <p className="text-xs text-fg-muted">{t('actsAsYou')}</p>
      <FormRootError form={form} />
      <div className="flex justify-end"><SubmitButton form={form}>{t('createKey')}</SubmitButton></div>
    </Form>
  );
}

function KeysTable({ isAdmin }: { isAdmin: boolean }) {
  const t = useTranslations('settingsL.apiKeys');
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: KEY, queryFn: () => api.get<ApiKeyDTO[]>('/api-keys') });
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<ApiKeyCreatedDTO | null>(null);
  const [confirm, setConfirm] = useState<ApiKeyDTO | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/api-keys/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: KEY }); toast.success(t('keyRevoked')); setConfirm(null); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rows = keys.data ?? [];

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Dialog open={open} onOpenChange={setOpen}>
          <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />{t('newKey')}</Button>
          {open && (
            <DialogContent title={t('newKeyTitle')} description={t('newKeyDescription')} className="w-[min(640px,calc(100vw-32px))]">
              <NewKeyForm isAdmin={isAdmin} onCreated={(r) => { setOpen(false); setCreated(r); }} />
            </DialogContent>
          )}
        </Dialog>
      </div>
      {keys.isLoading ? (
        <div className="flex flex-col gap-2">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-11" />)}</div>
      ) : !rows.length ? (
        <Card><EmptyState compact icon={<KeyRound className="h-6 w-6" />} title={t('emptyTitle')} description={t('emptyDescription')} /></Card>
      ) : (
        <TableContainer>
          <Table className="min-w-[760px]">
            <TableHeader><TableRow>
              <TableHead>{t('colName')}</TableHead><TableHead>{t('colKey')}</TableHead><TableHead>{t('colScopes')}</TableHead>
              {isAdmin && <TableHead>{t('colCreatedBy')}</TableHead>}<TableHead>{t('colLastUsed')}</TableHead><TableHead>{t('colStatus')}</TableHead><TableHead><span className="sr-only">{t('colActions')}</span></TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.map((k) => (
                <TableRow key={k.id} className={k.status !== 'active' ? 'text-fg-muted' : ''}>
                  <TableCell><div className="font-medium">{k.name}</div><div className="text-2xs text-fg-subtle">{t('createdMeta', { date: fmtDateTime(k.createdAt) })} · {k.rateLimitPerMinute}/min</div></TableCell>
                  <TableCell><code className="font-mono text-xs">{k.prefix}_…</code></TableCell>
                  <TableCell>
                    <div className="flex max-w-[280px] flex-wrap gap-1">{k.scopes.map((s) => <Badge key={s}>{s}</Badge>)}</div>
                    {isAdmin && <div className="mt-1.5"><KeySensitiveToggle apiKey={k} queryKey={KEY} /></div>}
                  </TableCell>
                  {isAdmin && <TableCell>{k.createdBy?.name ?? t('removedMember')}</TableCell>}
                  <TableCell>{fmtRelative(k.lastUsedAt)}</TableCell>
                  <TableCell>
                    <StatusDot tone={STATUS_TONE[k.status]} label={t(`status.${k.status}`)} />
                    {k.status === 'active' && k.expiresAt && <div className="mt-0.5 text-2xs text-fg-subtle">{t('until', { date: fmtDateTime(k.expiresAt) })}</div>}
                  </TableCell>
                  <TableCell className="text-right">
                    {k.status === 'active' && <Button size="sm" variant="ghost" className="text-negative hover:text-negative" aria-label={t('revokeAria', { name: k.name })} onClick={() => setConfirm(k)}><Trash2 className="h-3.5 w-3.5" />{t('revoke')}</Button>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {created && (
        <SecretOnceDialog open title={t('createdTitle', { name: created.apiKey.name })} secret={created.key} onClose={() => setCreated(null)}
          hint={t('copyNow')} />
      )}
      <Dialog open={!!confirm} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        {confirm && (
          <DialogContent title={t('revokeTitle')} description={t('revokeDescription', { name: confirm.name, prefix: confirm.prefix })}>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setConfirm(null)}>{t('cancel')}</Button>
              <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(confirm.id)}>{t('revokeKey')}</Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

export function ApiKeysSection() {
  const t = useTranslations('settingsL.apiKeys');
  const me = useMe();
  const role = me.data?.role;
  const isAdmin = role === 'owner' || role === 'admin';
  const [tab, setTab] = useState('keys');
  return (
    <SettingsSection
        title={t('title')}
        description={isAdmin ? t('descriptionAdmin') : t('descriptionMember')}>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="keys">{t('tabKeys')}</TabsTrigger>
          <TabsTrigger value="reference">{t('tabReference')}</TabsTrigger>
        </TabsList>
        <TabsContent value="keys" className="focus:outline-none">{tab === 'keys' && (role === 'viewer' || role === 'guest'
          ? <Card className="p-4 text-ui text-fg-muted">{t('membersOnly')}</Card>
          : <KeysTable isAdmin={isAdmin} />)}</TabsContent>
        <TabsContent value="reference" className="focus:outline-none">{tab === 'reference' && <ApiReference />}</TabsContent>
      </Tabs>
    </SettingsSection>
  );
}

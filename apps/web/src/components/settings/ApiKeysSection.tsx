'use client';
// Phase 6 — Settings → API keys (agent P): create (shown once), list, revoke, and the /api/v1 reference.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import {
  ADMIN_ONLY_SCOPES, API_KEY_DEFAULT_RATE, API_KEY_MAX_RATE, API_SCOPES, API_SCOPE_LABELS,
  type ApiKeyCreatedDTO, type ApiKeyDTO, type ApiScope, type CreateApiKeyInput,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useMe } from '@/lib/hooks';
import {
  Badge, Button, Card, Checkbox, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton, Tabs, TabsContent, TabsList, TabsTrigger,
} from '@/components/ui';
import { ApiReference } from '@/components/developer/ApiReference';
import { SecretOnceDialog, fmtDateTime, fmtRelative, td, th } from '@/components/developer/shared';
import { SectionHeading } from './ProfileMemory';

const KEY = ['api-keys'];
const EXPIRY = [
  { label: 'never', days: 0 }, { label: 'days30', days: 30 }, { label: 'days90', days: 90 }, { label: 'year1', days: 365 },
] as const;
const STATUS_TONE = { active: 'positive', expired: 'caution', revoked: 'neutral' } as const;

function NewKeyForm({ isAdmin, onCreated }: { isAdmin: boolean; onCreated: (r: ApiKeyCreatedDTO) => void }) {
  const t = useTranslations('settingsL.apiKeys');
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiScope[]>(['files:read', 'assist']);
  const [rate, setRate] = useState(API_KEY_DEFAULT_RATE);
  const [days, setDays] = useState(0);
  const create = useMutation({
    mutationFn: () => {
      const body: CreateApiKeyInput = { name: name.trim(), scopes, rateLimitPerMinute: rate, ...(days ? { expiresInDays: days } : {}) };
      return api.post<ApiKeyCreatedDTO>('/api-keys', body);
    },
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: KEY }); onCreated(r); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = (s: ApiScope, on: boolean) => setScopes((x) => (on ? [...new Set([...x, s])] : x.filter((y) => y !== s)));
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
      <Field label={t('nameLabel')} htmlFor="ak-name" hint={t('nameHint')}>
        <Input id="ak-name" autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      </Field>
      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-fg-muted">{t('scopes')}</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {API_SCOPES.map((s) => {
            const locked = ADMIN_ONLY_SCOPES.includes(s) && !isAdmin;
            return (
              <label key={s} className={`flex items-start gap-2 rounded-md border border-border px-2.5 py-2 ${locked ? 'opacity-50' : 'cursor-pointer hover:bg-surface-2'}`}>
                <Checkbox checked={scopes.includes(s)} disabled={locked} onCheckedChange={(v) => toggle(s, v === true)} aria-label={s} className="mt-0.5" />
                <span className="min-w-0">
                  <span className="block font-mono text-[12px]">{s}</span>
                  <span className="block text-[11.5px] text-fg-muted">{API_SCOPE_LABELS[s]}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('rateLabel')} htmlFor="ak-rate">
          <Input id="ak-rate" type="number" min={10} max={API_KEY_MAX_RATE} value={rate} onChange={(e) => setRate(Math.max(10, Math.min(API_KEY_MAX_RATE, Number(e.target.value) || API_KEY_DEFAULT_RATE)))} />
        </Field>
        <Field label={t('expires')} htmlFor="ak-exp">
          <Select id="ak-exp" value={days} onChange={(e) => setDays(Number(e.target.value))}>{EXPIRY.map((x) => <option key={x.days} value={x.days}>{t(`expiry.${x.label}`)}</option>)}</Select>
        </Field>
      </div>
      <p className="text-[12px] text-fg-muted">{t('actsAsYou')}</p>
      <div className="flex justify-end"><Button type="submit" loading={create.isPending} disabled={!name.trim() || !scopes.length}>{t('createKey')}</Button></div>
    </form>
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
      <div className="mb-3 flex justify-end">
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
        <Card><EmptyState icon={<KeyRound className="h-6 w-6" />} title={t('emptyTitle')} description={t('emptyDescription')} /></Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead className="border-b border-border"><tr>
              <th className={th}>{t('colName')}</th><th className={th}>{t('colKey')}</th><th className={th}>{t('colScopes')}</th>
              {isAdmin && <th className={th}>{t('colCreatedBy')}</th>}<th className={th}>{t('colLastUsed')}</th><th className={th}>{t('colStatus')}</th><th className={th}><span className="sr-only">{t('colActions')}</span></th>
            </tr></thead>
            <tbody className="divide-y divide-border">
              {rows.map((k) => (
                <tr key={k.id} className={k.status !== 'active' ? 'text-fg-muted' : ''}>
                  <td className={td}><div className="font-medium">{k.name}</div><div className="text-[11px] text-fg-subtle">{t('createdMeta', { date: fmtDateTime(k.createdAt) })} · {k.rateLimitPerMinute}/min</div></td>
                  <td className={td}><code className="font-mono text-[12px]">{k.prefix}_…</code></td>
                  <td className={td}><div className="flex max-w-[280px] flex-wrap gap-1">{k.scopes.map((s) => <Badge key={s}>{s}</Badge>)}</div></td>
                  {isAdmin && <td className={td}>{k.createdBy?.name ?? t('removedMember')}</td>}
                  <td className={td}>{fmtRelative(k.lastUsedAt)}</td>
                  <td className={td}>
                    <Badge tone={STATUS_TONE[k.status]}>{t(`status.${k.status}`)}</Badge>
                    {k.status === 'active' && k.expiresAt && <div className="mt-0.5 text-[11px] text-fg-subtle">{t('until', { date: fmtDateTime(k.expiresAt) })}</div>}
                  </td>
                  <td className={`${td} text-right`}>
                    {k.status === 'active' && <Button size="sm" variant="ghost" aria-label={t('revokeAria', { name: k.name })} onClick={() => setConfirm(k)}><Trash2 className="h-3.5 w-3.5" />{t('revoke')}</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {created && (
        <SecretOnceDialog open title={t('createdTitle', { name: created.apiKey.name })} secret={created.key} onClose={() => setCreated(null)}
          hint={t('copyNow')} />
      )}
      <Dialog open={!!confirm} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        {confirm && (
          <DialogContent title={t('revokeTitle')} description={t('revokeDescription', { name: confirm.name, prefix: confirm.prefix })}>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirm(null)}>{t('cancel')}</Button>
              <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(confirm.id)}>{t('revokeKey')}</Button>
            </div>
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
    <section>
      <SectionHeading
        title={t('title')}
        description={isAdmin ? t('descriptionAdmin') : t('descriptionMember')}
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="keys">{t('tabKeys')}</TabsTrigger>
          <TabsTrigger value="reference">{t('tabReference')}</TabsTrigger>
        </TabsList>
        <TabsContent value="keys" className="focus:outline-none">{tab === 'keys' && (role === 'viewer' || role === 'guest'
          ? <Card className="p-4 text-[13px] text-fg-muted">{t('membersOnly')}</Card>
          : <KeysTable isAdmin={isAdmin} />)}</TabsContent>
        <TabsContent value="reference" className="focus:outline-none">{tab === 'reference' && <ApiReference />}</TabsContent>
      </Tabs>
    </section>
  );
}

'use client';
// Phase 6 — Settings → API keys (agent P): create (shown once), list, revoke, and the /api/v1 reference.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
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
  { label: 'Never', days: 0 }, { label: '30 days', days: 30 }, { label: '90 days', days: 90 }, { label: '1 year', days: 365 },
] as const;
const STATUS_TONE = { active: 'positive', expired: 'caution', revoked: 'neutral' } as const;

function NewKeyForm({ isAdmin, onCreated }: { isAdmin: boolean; onCreated: (r: ApiKeyCreatedDTO) => void }) {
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
      <Field label="Name" htmlFor="ak-name" hint="What uses this key, e.g. “Matter sync job”.">
        <Input id="ak-name" autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      </Field>
      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-fg-muted">Scopes</legend>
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
        <Field label="Rate limit (requests / minute)" htmlFor="ak-rate">
          <Input id="ak-rate" type="number" min={10} max={API_KEY_MAX_RATE} value={rate} onChange={(e) => setRate(Math.max(10, Math.min(API_KEY_MAX_RATE, Number(e.target.value) || API_KEY_DEFAULT_RATE)))} />
        </Field>
        <Field label="Expires" htmlFor="ak-exp">
          <Select id="ak-exp" value={days} onChange={(e) => setDays(Number(e.target.value))}>{EXPIRY.map((x) => <option key={x.days} value={x.days}>{x.label}</option>)}</Select>
        </Field>
      </div>
      <p className="text-[12px] text-fg-muted">The key acts as you: it can only reach what you can, and stops working if you leave the workspace.</p>
      <div className="flex justify-end"><Button type="submit" loading={create.isPending} disabled={!name.trim() || !scopes.length}>Create key</Button></div>
    </form>
  );
}

function KeysTable({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: KEY, queryFn: () => api.get<ApiKeyDTO[]>('/api-keys') });
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<ApiKeyCreatedDTO | null>(null);
  const [confirm, setConfirm] = useState<ApiKeyDTO | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/api-keys/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: KEY }); toast.success('Key revoked'); setConfirm(null); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rows = keys.data ?? [];

  return (
    <>
      <div className="mb-3 flex justify-end">
        <Dialog open={open} onOpenChange={setOpen}>
          <Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />New key</Button>
          {open && (
            <DialogContent title="New API key" description="Use it as Authorization: Bearer edk_live_… on /api/v1." className="w-[min(640px,calc(100vw-32px))]">
              <NewKeyForm isAdmin={isAdmin} onCreated={(r) => { setOpen(false); setCreated(r); }} />
            </DialogContent>
          )}
        </Dialog>
      </div>
      {keys.isLoading ? (
        <div className="flex flex-col gap-2">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-11" />)}</div>
      ) : !rows.length ? (
        <Card><EmptyState icon={<KeyRound className="h-6 w-6" />} title="No API keys yet" description="Create a key to call the Edura API from scripts, integrations and your own apps." /></Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead className="border-b border-border"><tr>
              <th className={th}>Name</th><th className={th}>Key</th><th className={th}>Scopes</th>
              {isAdmin && <th className={th}>Created by</th>}<th className={th}>Last used</th><th className={th}>Status</th><th className={th}><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody className="divide-y divide-border">
              {rows.map((k) => (
                <tr key={k.id} className={k.status !== 'active' ? 'text-fg-muted' : ''}>
                  <td className={td}><div className="font-medium">{k.name}</div><div className="text-[11px] text-fg-subtle">Created {fmtDateTime(k.createdAt)} · {k.rateLimitPerMinute}/min</div></td>
                  <td className={td}><code className="font-mono text-[12px]">{k.prefix}_…</code></td>
                  <td className={td}><div className="flex max-w-[280px] flex-wrap gap-1">{k.scopes.map((s) => <Badge key={s}>{s}</Badge>)}</div></td>
                  {isAdmin && <td className={td}>{k.createdBy?.name ?? 'Removed member'}</td>}
                  <td className={td}>{fmtRelative(k.lastUsedAt)}</td>
                  <td className={td}>
                    <Badge tone={STATUS_TONE[k.status]}>{k.status}</Badge>
                    {k.status === 'active' && k.expiresAt && <div className="mt-0.5 text-[11px] text-fg-subtle">until {fmtDateTime(k.expiresAt)}</div>}
                  </td>
                  <td className={`${td} text-right`}>
                    {k.status === 'active' && <Button size="sm" variant="ghost" aria-label={`Revoke ${k.name}`} onClick={() => setConfirm(k)}><Trash2 className="h-3.5 w-3.5" />Revoke</Button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {created && (
        <SecretOnceDialog open title={`Key “${created.apiKey.name}” created`} secret={created.key} onClose={() => setCreated(null)}
          hint="Copy the key now. Edura stores only a hash of it." />
      )}
      <Dialog open={!!confirm} onOpenChange={(o) => { if (!o) setConfirm(null); }}>
        {confirm && (
          <DialogContent title="Revoke this key?" description={`“${confirm.name}” (${confirm.prefix}) stops working immediately. This cannot be undone.`}>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirm(null)}>Cancel</Button>
              <Button variant="danger" loading={revoke.isPending} onClick={() => revoke.mutate(confirm.id)}>Revoke key</Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

export function ApiKeysSection() {
  const me = useMe();
  const role = me.data?.role;
  const isAdmin = role === 'owner' || role === 'admin';
  const [tab, setTab] = useState('keys');
  return (
    <section>
      <SectionHeading
        title="API keys"
        description={isAdmin
          ? 'Keys for the Edura API (/api/v1). Each key acts as the member who created it, limited to its scopes and rate limit. As an admin you see every key in the workspace.'
          : 'Keys for the Edura API (/api/v1). A key acts as you, limited to its scopes and rate limit.'}
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="keys">Keys</TabsTrigger>
          <TabsTrigger value="reference">API reference</TabsTrigger>
        </TabsList>
        <TabsContent value="keys" className="focus:outline-none">{tab === 'keys' && (role === 'viewer' || role === 'guest'
          ? <Card className="p-4 text-[13px] text-fg-muted">Only workspace members can create API keys.</Card>
          : <KeysTable isAdmin={isAdmin} />)}</TabsContent>
        <TabsContent value="reference" className="focus:outline-none">{tab === 'reference' && <ApiReference />}</TabsContent>
      </Tabs>
    </section>
  );
}

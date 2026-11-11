'use client';
// Phase 5 — customer-managed keys: configure, test (round trip), enable, rotate, check, switch back.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FlaskConical, KeyRound, RefreshCw, RotateCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { KeyConfigInput, KeyTestResultDTO, SecurityKeyDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Input, Select, Skeleton } from '@/components/ui';
import { SectionHeading } from '@/components/settings/ProfileMemory';
import { fmtDateTime } from './shared';

type Provider = 'vault_transit' | 'aws_kms';
interface Form {
  provider: Provider;
  address: string; token: string; keyName: string; mount: string; namespace: string;
  region: string; keyId: string; accessKeyId: string; secretAccessKey: string; sessionToken: string; endpoint: string;
}
const EMPTY: Form = {
  provider: 'vault_transit', address: '', token: '', keyName: '', mount: 'transit', namespace: '',
  region: 'eu-west-1', keyId: '', accessKeyId: '', secretAccessKey: '', sessionToken: '', endpoint: '',
};
function toInput(f: Form): KeyConfigInput {
  return f.provider === 'vault_transit'
    ? { provider: 'vault_transit', address: f.address.trim(), token: f.token.trim(), keyName: f.keyName.trim(), ...(f.mount.trim() ? { mount: f.mount.trim() } : {}), ...(f.namespace.trim() ? { namespace: f.namespace.trim() } : {}) }
    : { provider: 'aws_kms', region: f.region.trim(), keyId: f.keyId.trim(), accessKeyId: f.accessKeyId.trim(), secretAccessKey: f.secretAccessKey.trim(), ...(f.sessionToken.trim() ? { sessionToken: f.sessionToken.trim() } : {}), ...(f.endpoint.trim() ? { endpoint: f.endpoint.trim() } : {}) };
}
const PROVIDER_LABEL: Record<string, string> = { local: 'Platform-managed key', vault_transit: 'HashiCorp Vault Transit', aws_kms: 'AWS KMS' };

function StatusBadge({ k }: { k: SecurityKeyDTO }) {
  if (k.provider === 'local') return <Badge>Platform key</Badge>;
  if (k.status === 'active') return <Badge tone="positive"><ShieldCheck className="h-3 w-3" /> Active</Badge>;
  if (k.status === 'revoked') return <Badge tone="negative"><ShieldAlert className="h-3 w-3" /> Revoked — files unreadable</Badge>;
  return <Badge tone="negative"><ShieldAlert className="h-3 w-3" /> Unreachable</Badge>;
}

export function KeysPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'keys'], queryFn: () => api.get<SecurityKeyDTO>('/security/keys') });
  const [form, setForm] = useState<Form>(EMPTY);
  const [tested, setTested] = useState<KeyTestResultDTO | null>(null);
  const [open, setOpen] = useState(false);
  const [rotateRef, setRotateRef] = useState('');
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setForm((f) => ({ ...f, [k]: v })); setTested(null); };
  const done = (data: SecurityKeyDTO, msg: string) => { qc.setQueryData(['security', 'keys'], data); qc.invalidateQueries({ queryKey: ['security', 'overview'] }); toast.success(msg); };

  const test = useMutation({ mutationFn: () => api.post<KeyTestResultDTO>('/security/keys/test', toInput(form)), onSuccess: setTested, onError: (e) => toast.error(errorMessage(e)) });
  const enable = useMutation({
    mutationFn: () => api.put<SecurityKeyDTO>('/security/keys', toInput(form)),
    onSuccess: (d) => { done(d, 'Customer-managed key enabled'); setOpen(false); setForm(EMPTY); setTested(null); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rotate = useMutation({
    mutationFn: () => api.post<SecurityKeyDTO>('/security/keys/rotate', rotateRef.trim() ? { keyRef: rotateRef.trim() } : {}),
    onSuccess: (d) => { done(d, 'Data key re-wrapped'); setRotateRef(''); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const check = useMutation({
    mutationFn: () => api.post<SecurityKeyDTO>('/security/keys/check'),
    onSuccess: (d) => { done(d, d.status === 'active' ? 'Key is reachable' : 'Key check failed'); }, onError: (e) => toast.error(errorMessage(e)),
  });
  const disable = useMutation({
    mutationFn: () => api.del<SecurityKeyDTO>('/security/keys'),
    onSuccess: (d) => done(d, 'Switched back to the platform key'), onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading) return <Skeleton className="h-64 rounded-lg" />;
  if (q.isError || !q.data) return <EmptyState title="Key status could not be loaded" description={errorMessage(q.error)} action={<Button variant="outline" onClick={() => q.refetch()}>Retry</Button>} />;
  const k = q.data;
  const external = k.provider !== 'local';
  const complete = form.provider === 'vault_transit' ? !!(form.address && form.token && form.keyName) : !!(form.region && form.keyId && form.accessKeyId && form.secretAccessKey);

  return (
    <section>
      <SectionHeading
        title="Customer-managed keys"
        description="Each workspace has its own data key; files are encrypted with it. With a customer-managed key, that data key is wrapped by a key you control and Edura keeps no other copy. Rotation re-wraps the data key; files are not re-encrypted."
        actions={<StatusBadge k={k} />}
      />
      <Card className={`mb-4 p-4 ${external && k.status !== 'active' ? 'border-negative' : ''}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-medium"><KeyRound className="h-4 w-4 text-fg-muted" /> {PROVIDER_LABEL[k.provider]}</div>
            <p className="mt-1 max-w-2xl text-[13px] text-fg-muted">{k.custody}</p>
            {external && (
              <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
                {Object.entries(k.details).map(([n, v]) => (
                  <div key={n} className="flex min-w-0 gap-2"><dt className="text-fg-subtle">{n}</dt><dd className="truncate font-mono" title={v}>{v}</dd></div>
                ))}
                <div className="flex gap-2"><dt className="text-fg-subtle">last checked</dt><dd>{fmtDateTime(k.lastCheckedAt)}</dd></div>
                <div className="flex gap-2"><dt className="text-fg-subtle">rotated</dt><dd>{fmtDateTime(k.rotatedAt)}</dd></div>
              </dl>
            )}
            {external && k.status !== 'active' && (
              <p role="alert" className="mt-3 rounded-md bg-negative-soft p-2.5 text-xs text-negative">
                {k.status === 'revoked'
                  ? 'The key provider refused to unwrap the data key. Files in this workspace cannot be read or processed until access is restored. Edura will not fall back to its own key.'
                  : 'The key provider could not be reached. Files cannot be decrypted until it answers again.'}
                {k.error && <span className="mt-1 block font-mono">{k.error}</span>}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {external && <Button variant="outline" size="sm" onClick={() => check.mutate()} loading={check.isPending}><RefreshCw className="h-3.5 w-3.5" /> Check now</Button>}
            <Button size="sm" onClick={() => setOpen(true)}>{external ? 'Replace key' : 'Use my own key'}</Button>
          </div>
        </div>
        {external && (
          <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-4">
            <Field label="Rotate" htmlFor="rotate-ref" hint="Leave empty to re-wrap with the newest version of the same key, or name another key at the same provider." className="min-w-[240px] flex-1">
              <Input id="rotate-ref" value={rotateRef} onChange={(e) => setRotateRef(e.target.value)} placeholder={k.keyRef ?? ''} className="h-9" />
            </Field>
            <Button variant="secondary" onClick={() => rotate.mutate()} loading={rotate.isPending} disabled={k.status !== 'active'}><RotateCw className="h-4 w-4" /> Re-wrap</Button>
            <Button
              variant="ghost"
              onClick={() => { if (window.confirm('Switch back to the platform-managed key? Edura will again be able to decrypt this workspace without your key.')) disable.mutate(); }}
              loading={disable.isPending}
              disabled={k.status !== 'active'}
            >
              Use platform key
            </Button>
          </div>
        )}
      </Card>

      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setTested(null); }}>
        <DialogContent title={external ? 'Replace the customer-managed key' : 'Use your own key'} description="Test the connection first. Enabling wraps the current data key with your key and removes the platform-wrapped copy." className="max-w-xl">
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (tested?.ok) enable.mutate(); else test.mutate(); }}>
            <Field label="Provider" htmlFor="kp">
              <Select id="kp" value={form.provider} onChange={(e) => set('provider', e.target.value as Provider)}>
                <option value="vault_transit">HashiCorp Vault Transit</option>
                <option value="aws_kms">AWS KMS</option>
              </Select>
            </Field>
            {form.provider === 'vault_transit' ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Vault address" htmlFor="va" className="sm:col-span-2"><Input id="va" type="url" value={form.address} onChange={(e) => set('address', e.target.value)} placeholder="https://vault.firm.example:8200" /></Field>
                <Field label="Key name" htmlFor="vk"><Input id="vk" value={form.keyName} onChange={(e) => set('keyName', e.target.value)} placeholder="edura-workspace" /></Field>
                <Field label="Transit mount" htmlFor="vm"><Input id="vm" value={form.mount} onChange={(e) => set('mount', e.target.value)} /></Field>
                <Field label="Token" htmlFor="vt" hint="Needs encrypt, decrypt and rewrap on the key. Stored encrypted; never shown again."><Input id="vt" type="password" autoComplete="off" value={form.token} onChange={(e) => set('token', e.target.value)} /></Field>
                <Field label="Namespace (Enterprise)" htmlFor="vn"><Input id="vn" value={form.namespace} onChange={(e) => set('namespace', e.target.value)} /></Field>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Key ARN or id" htmlFor="ak" className="sm:col-span-2"><Input id="ak" value={form.keyId} onChange={(e) => set('keyId', e.target.value)} placeholder="arn:aws:kms:eu-west-1:111122223333:key/…" /></Field>
                <Field label="Region" htmlFor="ar"><Input id="ar" value={form.region} onChange={(e) => set('region', e.target.value)} /></Field>
                <Field label="Endpoint (optional)" htmlFor="ae"><Input id="ae" type="url" value={form.endpoint} onChange={(e) => set('endpoint', e.target.value)} placeholder="VPC or FIPS endpoint" /></Field>
                <Field label="Access key id" htmlFor="aid"><Input id="aid" autoComplete="off" value={form.accessKeyId} onChange={(e) => set('accessKeyId', e.target.value)} /></Field>
                <Field label="Secret access key" htmlFor="asec" hint="IAM: kms:Encrypt, kms:Decrypt, kms:ReEncrypt* on this key only."><Input id="asec" type="password" autoComplete="off" value={form.secretAccessKey} onChange={(e) => set('secretAccessKey', e.target.value)} /></Field>
                <Field label="Session token (optional)" htmlFor="ast" className="sm:col-span-2"><Input id="ast" type="password" autoComplete="off" value={form.sessionToken} onChange={(e) => set('sessionToken', e.target.value)} /></Field>
              </div>
            )}
            {tested && (
              <p role="status" className={`rounded-md p-2.5 text-xs ${tested.ok ? 'bg-positive-soft text-positive' : 'bg-negative-soft text-negative'}`}>
                {tested.ok ? `Round trip succeeded (${tested.latencyMs} ms): wrap and unwrap returned the same bytes.` : `Test failed: ${tested.error}`}
              </p>
            )}
            <p className="text-xs text-fg-muted">If this key is later revoked or disabled, the workspace&apos;s files become unreadable within about five minutes. Keep it backed up.</p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => test.mutate()} loading={test.isPending} disabled={!complete}><FlaskConical className="h-4 w-4" /> Test round trip</Button>
              <Button type="button" onClick={() => enable.mutate()} loading={enable.isPending} disabled={!complete || !tested?.ok}>Enable</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}

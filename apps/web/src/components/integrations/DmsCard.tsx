'use client';
// Phase 4 — Integrations: DMS connections (Google Drive, SharePoint/OneDrive) and folder → Vault syncs. Owned by agent X.
// Phase 5 (agent L): live-update status per sync (Drive channels / Graph subscriptions).
import { useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronRight, FolderOpen, FolderSync, HardDrive, Plus, RefreshCw, Trash2, Unplug } from 'lucide-react';
import {
  DMS_PROVIDER_LABELS,
  type DmsConnectionDTO, type DmsFolderDTO, type DmsProviderDTO, type DmsProviderName, type DmsSchedule, type DmsSyncDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects } from '@/lib/hooks';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Select, Skeleton, Spinner } from '@/components/ui';
import { LiveSyncBadge, LiveSyncNote, useDmsLive } from './LiveSyncStatus';

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never');
const SCHEDULES: Array<{ value: DmsSchedule; label: string }> = [
  { value: 'hourly', label: 'Hourly' }, { value: 'daily', label: 'Daily' }, { value: 'manual', label: 'Manual only' },
];

function FolderPicker({ connection, value, onChange }: { connection: DmsConnectionDTO; value: DmsFolderDTO | null; onChange: (f: DmsFolderDTO) => void }) {
  const [trail, setTrail] = useState<DmsFolderDTO[]>([]);
  const parent = trail[trail.length - 1];
  const q = useQuery({
    queryKey: ['dms', 'folders', connection.id, parent?.id ?? 'root'],
    queryFn: () => api.get<DmsFolderDTO[]>(`/dms/connections/${connection.id}/folders${parent ? `?parentId=${encodeURIComponent(parent.id)}&parentPath=${encodeURIComponent(parent.path)}` : ''}`),
  });
  return (
    <div className="rounded-md border border-border">
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1.5 text-xs text-fg-muted">
        <button type="button" className="rounded px-1 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => setTrail([])}>Root</button>
        {trail.map((f, i) => (
          <span key={f.id} className="flex items-center gap-1">
            <ChevronRight className="h-3 w-3" aria-hidden />
            <button type="button" className="rounded px-1 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => setTrail(trail.slice(0, i + 1))}>{f.name}</button>
          </span>
        ))}
      </div>
      <ul className="max-h-56 overflow-y-auto py-1">
        {q.isLoading && <li className="flex justify-center py-4"><Spinner /></li>}
        {q.isError && <li className="px-3 py-2 text-xs text-negative">{errorMessage(q.error)}</li>}
        {q.data?.length === 0 && <li className="px-3 py-2 text-xs text-fg-muted">No sub-folders.</li>}
        {q.data?.map((f) => (
          <li key={f.id} className={`flex items-center justify-between gap-2 px-2 ${value?.id === f.id ? 'bg-surface-2' : ''}`}>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => onChange(f)} aria-pressed={value?.id === f.id}>
              <FolderOpen className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden /> <span className="truncate">{f.name}</span>
            </button>
            <Button type="button" size="sm" variant="ghost" aria-label={`Open ${f.name}`} onClick={() => setTrail([...trail, f])}><ChevronRight className="h-4 w-4" /></Button>
          </li>
        ))}
      </ul>
      {value && <p className="border-t border-border px-3 py-1.5 text-xs text-fg-muted">Selected: <span className="font-medium text-fg">{value.path}</span></p>}
    </div>
  );
}

function AddSyncDialog({ open, onOpenChange, connections }: { open: boolean; onOpenChange: (o: boolean) => void; connections: DmsConnectionDTO[] }) {
  const qc = useQueryClient();
  const projects = useProjects(open);
  const mine = connections.filter((c) => c.mine && c.status === 'active');
  const [connectionId, setConnectionId] = useState('');
  const [folder, setFolder] = useState<DmsFolderDTO | null>(null);
  const [projectId, setProjectId] = useState('');
  const [schedule, setSchedule] = useState<DmsSchedule>('daily');
  const connection = mine.find((c) => c.id === (connectionId || mine[0]?.id));
  const create = useMutation({
    mutationFn: () => api.post<DmsSyncDTO>('/dms/syncs', { connectionId: connection!.id, projectId, remoteFolderId: folder!.id, remotePath: folder!.path, schedule }),
    onSuccess: () => { toast.success('Sync created; the first run has started'); onOpenChange(false); setFolder(null); qc.invalidateQueries({ queryKey: ['dms'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Sync a folder into Vault" description="One-way: new and changed files are copied in, deleted files are removed from the project. Only folders your account can read are listed." className="max-w-xl">
        {mine.length === 0 ? (
          <p className="text-sm text-fg-muted">Connect an account first.</p>
        ) : (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
            <Field label="Account" htmlFor="sync-conn">
              <Select id="sync-conn" value={connection?.id ?? ''} onChange={(e) => { setConnectionId(e.target.value); setFolder(null); }}>
                {mine.map((c) => <option key={c.id} value={c.id}>{DMS_PROVIDER_LABELS[c.provider]} · {c.accountEmail}</option>)}
              </Select>
            </Field>
            {connection && <Field label="Folder"><FolderPicker key={connection.id} connection={connection} value={folder} onChange={setFolder} /></Field>}
            <Field label="Vault project" htmlFor="sync-project" hint="You need edit access. The project's own permissions apply to synced files.">
              <Select id="sync-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">Choose a project…</option>
                {(projects.data ?? []).filter((p) => p.permission !== 'view').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <Field label="Schedule" htmlFor="sync-schedule">
              <Select id="sync-schedule" value={schedule} onChange={(e) => setSchedule(e.target.value as DmsSchedule)}>
                {SCHEDULES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </Select>
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button type="submit" disabled={!folder || !projectId} loading={create.isPending}>Create sync</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

const statusTone = (s: string) => (s === 'active' || s === 'idle' ? 'positive' : s === 'syncing' ? 'accent' : 'negative') as 'positive' | 'accent' | 'negative';

export function DmsCard() {
  const qc = useQueryClient();
  const providers = useQuery({ queryKey: ['dms', 'providers'], queryFn: () => api.get<DmsProviderDTO[]>('/dms/providers') });
  const connections = useQuery({ queryKey: ['dms', 'connections'], queryFn: () => api.get<DmsConnectionDTO[]>('/dms/connections') });
  const syncs = useQuery({
    queryKey: ['dms', 'syncs'], queryFn: () => api.get<DmsSyncDTO[]>('/dms/syncs'),
    refetchInterval: (q) => ((q.state.data ?? []).some((s) => s.status === 'syncing') ? 4000 : false),
  });
  const [adding, setAdding] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['dms'] });
  const live = useDmsLive();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  // Result of the OAuth redirect (?dms=connected or ?dms_error=…): toast once, then drop the flag from the URL.
  useEffect(() => {
    const ok = params.get('dms');
    const err = params.get('dms_error');
    if (!ok && !err) return;
    if (ok === 'connected') toast.success('Account connected. Choose a folder to sync.');
    if (err) toast.error(err.slice(0, 200));
    const next = new URLSearchParams(params.toString());
    next.delete('dms');
    next.delete('dms_error');
    router.replace(`${pathname}${next.toString() ? `?${next.toString()}` : ''}`, { scroll: false });
  }, [params, router, pathname]);

  const connect = useMutation({
    mutationFn: (p: DmsProviderName) => api.post<{ url: string }>(`/dms/oauth/${p}/start`),
    onSuccess: (r) => { window.location.href = r.url; },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const disconnect = useMutation({
    mutationFn: (id: string) => api.del(`/dms/connections/${id}`),
    onSuccess: () => { toast.success('Disconnected. Synced files stay in Vault.'); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const runNow = useMutation({
    mutationFn: (id: string) => api.post(`/dms/syncs/${id}/run`),
    onSuccess: () => { toast.success('Sync queued'); setTimeout(refresh, 1500); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setSchedule = useMutation({
    mutationFn: (a: { id: string; schedule: DmsSchedule }) => api.patch(`/dms/syncs/${a.id}`, { schedule: a.schedule }),
    onSuccess: () => refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const removeSync = useMutation({
    mutationFn: (a: { id: string; removeFiles: boolean }) => api.del(`/dms/syncs/${a.id}?removeFiles=${a.removeFiles}`),
    onSuccess: () => { toast.success('Sync removed'); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="font-display text-lg leading-tight">Document management</h3>
          </div>
          <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-fg-muted">
            Connect your own Google Drive or SharePoint / OneDrive account (read-only) and keep a folder in sync with a Vault project.
            Each synced file keeps a link to its source and its remote path.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {providers.data?.map((p) => (
            <Button key={p.provider} size="sm" variant="outline" disabled={!p.configured} loading={connect.isPending && connect.variables === p.provider}
              title={p.configured ? undefined : 'Not configured on this server'} onClick={() => connect.mutate(p.provider)}>
              <Plus className="h-4 w-4" /> {p.label}{!p.configured && ' (not configured)'}
            </Button>
          ))}
        </div>
      </div>

      <div className="px-4 py-3">
        <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-fg-muted">Connections</h4>
        {connections.isLoading && <Skeleton className="h-12 rounded-md" />}
        {connections.isError && <p className="text-sm text-negative">{errorMessage(connections.error)}</p>}
        {connections.data?.length === 0 && <p className="text-sm text-fg-muted">No accounts connected.</p>}
        <ul className="flex flex-col gap-2">
          {connections.data?.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{DMS_PROVIDER_LABELS[c.provider]}</span>
                  <span className="truncate text-fg-muted">{c.accountEmail}</span>
                  <Badge tone={statusTone(c.status)}>{c.status}</Badge>
                </div>
                <p className="text-xs text-fg-muted">{c.mine ? 'Yours' : `Connected by ${c.owner.name}`} · {c.syncCount} sync{c.syncCount === 1 ? '' : 's'}{c.error ? ` · ${c.error}` : ''}</p>
              </div>
              <div className="flex gap-2">
                {c.mine && c.status !== 'active' && <Button size="sm" variant="outline" onClick={() => connect.mutate(c.provider)}>Reconnect</Button>}
                <Button size="sm" variant="ghost" onClick={() => { if (confirm('Disconnect this account? Its syncs stop; files already synced stay in Vault.')) disconnect.mutate(c.id); }}><Unplug className="h-4 w-4" /> Disconnect</Button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="border-t border-border px-4 py-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-xs font-medium uppercase tracking-wide text-fg-muted">Folder syncs</h4>
          <Button size="sm" onClick={() => setAdding(true)} disabled={!connections.data?.some((c) => c.mine && c.status === 'active')}><FolderSync className="h-4 w-4" /> Add sync</Button>
        </div>
        <LiveSyncNote live={live.data} />
        {syncs.isLoading && <Skeleton className="h-16 rounded-md" />}
        {syncs.data?.length === 0 && <EmptyState icon={<FolderSync className="h-7 w-7" />} title="No folder syncs" description="Pick a remote folder and the Vault project it should feed." />}
        <ul className="flex flex-col gap-2">
          {syncs.data?.map((s) => (
            <li key={s.id} className="rounded-md border border-border px-3 py-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm"><span className="font-medium">{s.remotePath || s.remoteFolderId}</span> → {s.project.name}</p>
                  <p className="text-xs text-fg-muted">
                    {DMS_PROVIDER_LABELS[s.provider]} · {s.accountEmail} · {s.itemCount} file{s.itemCount === 1 ? '' : 's'} · last sync {fmt(s.lastSyncAt)}
                    {s.lastRun && ` (+${s.lastRun.added} ~${s.lastRun.updated} −${s.lastRun.removed}${s.lastRun.skipped ? `, ${s.lastRun.skipped} skipped` : ''})`}
                  </p>
                  {s.error && <p className="mt-1 text-xs text-negative">{s.error}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={statusTone(s.status)}>{s.status}</Badge>
                  <LiveSyncBadge sync={s} live={live.data} />
                  {s.mine ? (
                    <Select aria-label="Schedule" value={s.schedule} onChange={(e) => setSchedule.mutate({ id: s.id, schedule: e.target.value as DmsSchedule })} className="h-7 w-auto text-xs">
                      {SCHEDULES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </Select>
                  ) : <span className="text-xs text-fg-muted">{s.schedule}</span>}
                  <Button size="sm" variant="outline" onClick={() => runNow.mutate(s.id)} loading={runNow.isPending && runNow.variables === s.id}><RefreshCw className="h-3.5 w-3.5" /> Sync now</Button>
                  <Button size="icon" variant="ghost" aria-label="Remove sync" onClick={() => {
                    if (!confirm('Stop this sync?')) return;
                    removeSync.mutate({ id: s.id, removeFiles: confirm('Also delete the files it copied into the Vault project? Cancel keeps them.') });
                  }}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>
      {connections.data && <AddSyncDialog open={adding} onOpenChange={setAdding} connections={connections.data} />}
    </Card>
  );
}

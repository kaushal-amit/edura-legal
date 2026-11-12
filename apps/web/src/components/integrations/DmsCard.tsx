'use client';
// Phase 4 — Integrations: DMS connections (Google Drive, SharePoint/OneDrive) and folder → Vault syncs. Owned by agent X.
// Phase 5 (agent L): live-update status per sync (Drive channels / Graph subscriptions).
import { useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ChevronRight, FolderOpen, FolderSync, HardDrive, Plus, RefreshCw, Trash2, Unplug } from 'lucide-react';
import {
  DMS_PROVIDER_LABELS,
  type DmsConnectionDTO, type DmsFolderDTO, type DmsProviderDTO, type DmsProviderName, type DmsSchedule, type DmsSyncDTO,
} from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects } from '@/lib/hooks';
import { z } from 'zod';
import { Badge, Button, Card, Dialog, DialogContent, EmptyState, Field, Select, Skeleton } from '@/components/ui';
import { Form, FormField, FormRootError, SubmitButton, useZodForm } from '@/components/ui/form';
import { LiveSyncBadge, LiveSyncNote, useDmsLive } from './LiveSyncStatus';
import { confirmAsync } from '@/components/common/confirm';

const fmt = (iso: string | null, never: string) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : never);
const SCHEDULES: Array<{ value: DmsSchedule }> = [
  { value: 'hourly' }, { value: 'daily' }, { value: 'manual' },
];

function FolderPicker({ connection, value, onChange }: { connection: DmsConnectionDTO; value: DmsFolderDTO | null; onChange: (f: DmsFolderDTO) => void }) {
  const t = useTranslations('integrationsL.dms');
  const [trail, setTrail] = useState<DmsFolderDTO[]>([]);
  const parent = trail[trail.length - 1];
  const q = useQuery({
    queryKey: ['dms', 'folders', connection.id, parent?.id ?? 'root'],
    queryFn: () => api.get<DmsFolderDTO[]>(`/dms/connections/${connection.id}/folders${parent ? `?parentId=${encodeURIComponent(parent.id)}&parentPath=${encodeURIComponent(parent.path)}` : ''}`),
  });
  return (
    <div className="rounded-md border border-border">
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1.5 text-xs text-fg-muted">
        <button type="button" className="rounded px-1 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => setTrail([])}>{t('root')}</button>
        {trail.map((f, i) => (
          <span key={f.id} className="flex items-center gap-1">
            <ChevronRight className="h-3 w-3" aria-hidden />
            <button type="button" className="rounded px-1 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => setTrail(trail.slice(0, i + 1))}>{f.name}</button>
          </span>
        ))}
      </div>
      <ul className="max-h-56 overflow-y-auto py-1">
        {q.isLoading && <li className="space-y-1.5 px-2 py-1" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-7" />)}</li>}
        {q.isError && <li className="px-3 py-2 text-xs text-negative">{errorMessage(q.error)}</li>}
        {q.data?.length === 0 && <li className="px-3 py-2 text-xs text-fg-muted">{t('noSubfolders')}</li>}
        {q.data?.map((f) => (
          <li key={f.id} className={`flex items-center justify-between gap-2 px-2 ${value?.id === f.id ? 'bg-surface-2' : ''}`}>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1.5 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" onClick={() => onChange(f)} aria-pressed={value?.id === f.id}>
              <FolderOpen className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden /> <span className="truncate">{f.name}</span>
            </button>
            <Button type="button" size="sm" variant="ghost" aria-label={t('openName', { name: f.name })} onClick={() => setTrail([...trail, f])}><ChevronRight className="h-4 w-4" /></Button>
          </li>
        ))}
      </ul>
      {value && <p className="border-t border-border px-3 py-1.5 text-xs text-fg-muted">{t.rich('selected', { path: value.path, b: (c) => <span className="font-medium text-fg">{c}</span> })}</p>}
    </div>
  );
}

const syncSchema = z.object({
  connectionId: z.string(),
  projectId: z.string().min(1, { message: 'validation.choose' }),
  schedule: z.enum(['hourly', 'daily', 'manual']),
  folder: z.custom<DmsFolderDTO | null>().refine((v) => v != null, { message: 'validation.choose' }),
});

function AddSyncDialog({ open, onOpenChange, connections }: { open: boolean; onOpenChange: (o: boolean) => void; connections: DmsConnectionDTO[] }) {
  const t = useTranslations('integrationsL.dms');
  const qc = useQueryClient();
  const projects = useProjects(open);
  const mine = connections.filter((c) => c.mine && c.status === 'active');
  const form = useZodForm(syncSchema, { defaultValues: { connectionId: mine[0]?.id ?? '', projectId: '', schedule: 'daily' as DmsSchedule, folder: null as DmsFolderDTO | null } });
  const connection = mine.find((c) => c.id === form.watch('connectionId')) ?? mine[0];
  const create = useMutation({
    mutationFn: (v: z.output<typeof syncSchema>) => api.post<DmsSyncDTO>('/dms/syncs', {
      connectionId: connection!.id, projectId: v.projectId, remoteFolderId: v.folder!.id, remotePath: v.folder!.path, schedule: v.schedule,
    }),
    onSuccess: () => { toast.success(t('syncCreated')); onOpenChange(false); qc.invalidateQueries({ queryKey: ['dms'] }); },
    onError: (e) => form.setError('root', { message: errorMessage(e) }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('syncTitle')} description={t('syncDescription')} className="w-[min(576px,calc(100vw-32px))]">
        {mine.length === 0 ? (
          <p className="text-sm text-fg-muted">{t('connectFirst')}</p>
        ) : (
          <Form form={form} className="flex flex-col gap-4" onSubmit={(v) => create.mutateAsync(v).catch(() => undefined)}>
            <FormField form={form} name="connectionId" label={t('account')}>
              {(f) => (
                <Select {...f} onChange={(e) => { void f.onChange(e); form.setValue('folder', null); }}>
                  {mine.map((c) => <option key={c.id} value={c.id}>{DMS_PROVIDER_LABELS[c.provider]} · {c.accountEmail}</option>)}
                </Select>
              )}
            </FormField>
            {connection && (
              <FormField form={form} name="folder" label={t('folder')} required
                render={({ value, setValue }) => <FolderPicker key={connection.id} connection={connection} value={value} onChange={setValue} />} />
            )}
            <FormField form={form} name="projectId" label={t('vaultProject')} hint={t('vaultProjectHint')} required>
              {(f) => (
                <Select {...f}>
                  <option value="">{t('chooseProject')}</option>
                  {(projects.data ?? []).filter((p) => p.permission !== 'view').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              )}
            </FormField>
            <FormField form={form} name="schedule" label={t('schedule')}>
              {(f) => <Select {...f}>{SCHEDULES.map((s) => <option key={s.value} value={s.value}>{t(`schedules.${s.value}`)}</option>)}</Select>}
            </FormField>
            <FormRootError form={form} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
              <SubmitButton form={form}>{t('createSync')}</SubmitButton>
            </div>
          </Form>
        )}
      </DialogContent>
    </Dialog>
  );
}

const statusTone = (s: string) => (s === 'active' || s === 'idle' ? 'positive' : s === 'syncing' ? 'accent' : 'negative') as 'positive' | 'accent' | 'negative';

export function DmsCard() {
  const t = useTranslations('integrationsL.dms');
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
    if (ok === 'connected') toast.success(t('accountConnected'));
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
    onSuccess: () => { toast.success(t('disconnected')); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const runNow = useMutation({
    mutationFn: (id: string) => api.post(`/dms/syncs/${id}/run`),
    onSuccess: () => { toast.success(t('syncQueued')); setTimeout(refresh, 1500); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setSchedule = useMutation({
    mutationFn: (a: { id: string; schedule: DmsSchedule }) => api.patch(`/dms/syncs/${a.id}`, { schedule: a.schedule }),
    onSuccess: () => refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const removeSync = useMutation({
    mutationFn: (a: { id: string; removeFiles: boolean }) => api.del(`/dms/syncs/${a.id}?removeFiles=${a.removeFiles}`),
    onSuccess: () => { toast.success(t('syncRemoved')); refresh(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="text-sm font-semibold">{t('title')}</h3>
          </div>
          <p className="mt-1 max-w-2xl text-ui leading-relaxed text-fg-muted">
            {t('description')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {providers.data?.map((p) => (
            <Button key={p.provider} size="sm" variant="secondary" disabled={!p.configured} loading={connect.isPending && connect.variables === p.provider}
              title={p.configured ? undefined : t('notConfiguredServer')} onClick={() => connect.mutate(p.provider)}>
              <Plus className="h-4 w-4" /> {p.label}{!p.configured && ` ${t('notConfiguredSuffix')}`}
            </Button>
          ))}
        </div>
      </div>

      <div className="px-4 py-3">
        <h4 className="mb-2 text-xs font-medium uppercase tracking-wide text-fg-muted">{t('connections')}</h4>
        {connections.isLoading && <Skeleton className="h-12 rounded-md" />}
        {connections.isError && <p className="text-sm text-negative">{errorMessage(connections.error)}</p>}
        {connections.data?.length === 0 && <p className="text-sm text-fg-muted">{t('noAccounts')}</p>}
        <ul className="flex flex-col gap-2">
          {connections.data?.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{DMS_PROVIDER_LABELS[c.provider]}</span>
                  <span className="truncate text-fg-muted">{c.accountEmail}</span>
                  <Badge variant="dot" tone={statusTone(c.status)}>{c.status}</Badge>
                </div>
                <p className="text-xs text-fg-muted">{c.mine ? t('yours') : t('connectedBy', { name: c.owner.name })} · {t('syncCount', { count: c.syncCount })}{c.error ? ` · ${c.error}` : ''}</p>
              </div>
              <div className="flex gap-2">
                {c.mine && c.status !== 'active' && <Button size="sm" variant="secondary" onClick={() => connect.mutate(c.provider)}>{t('reconnect')}</Button>}
                <Button size="sm" variant="ghost" onClick={() => { void confirmAsync(t('disconnectConfirm')).then((ok) => { if (ok) disconnect.mutate(c.id); }); }}><Unplug className="h-4 w-4" /> {t('disconnect')}</Button>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="border-t border-border px-4 py-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-xs font-medium uppercase tracking-wide text-fg-muted">{t('folderSyncs')}</h4>
          <Button size="sm" onClick={() => setAdding(true)} disabled={!connections.data?.some((c) => c.mine && c.status === 'active')}><FolderSync className="h-4 w-4" /> {t('addSync')}</Button>
        </div>
        <LiveSyncNote live={live.data} />
        {syncs.isLoading && <Skeleton className="h-16 rounded-md" />}
        {syncs.data?.length === 0 && <EmptyState compact icon={<FolderSync className="h-7 w-7" />} title={t('noSyncsTitle')} description={t('noSyncsDescription')} />}
        <ul className="flex flex-col gap-2">
          {syncs.data?.map((s) => (
            <li key={s.id} className="rounded-md border border-border px-3 py-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm"><span className="font-medium">{s.remotePath || s.remoteFolderId}</span> → {s.project.name}</p>
                  <p className="text-xs text-fg-muted">
                    {DMS_PROVIDER_LABELS[s.provider]} · {s.accountEmail} · {t('fileCount', { count: s.itemCount })} · {t('lastSync', { when: fmt(s.lastSyncAt, t('never')) })}
                    {s.lastRun && ` (+${s.lastRun.added} ~${s.lastRun.updated} −${s.lastRun.removed}${s.lastRun.skipped ? `, ${t('skipped', { count: s.lastRun.skipped })}` : ''})`}
                  </p>
                  {s.error && <p className="mt-1 text-xs text-negative">{s.error}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="dot" tone={statusTone(s.status)}>{s.status}</Badge>
                  <LiveSyncBadge sync={s} live={live.data} />
                  {s.mine ? (
                    <Select aria-label={t('schedule')} value={s.schedule} onChange={(e) => setSchedule.mutate({ id: s.id, schedule: e.target.value as DmsSchedule })} className="h-7 w-auto text-xs">
                      {SCHEDULES.map((o) => <option key={o.value} value={o.value}>{t(`schedules.${o.value}`)}</option>)}
                    </Select>
                  ) : <span className="text-xs text-fg-muted">{s.schedule}</span>}
                  <Button size="sm" variant="secondary" onClick={() => runNow.mutate(s.id)} loading={runNow.isPending && runNow.variables === s.id}><RefreshCw className="h-3.5 w-3.5" /> {t('syncNow')}</Button>
                  <Button size="icon" variant="ghost" aria-label={t('removeSync')} onClick={() => {
                    void (async () => {
                      if (!(await confirmAsync(t('stopConfirm')))) return;
                      const removeFiles = await confirmAsync(t('deleteFilesConfirm'), { confirmLabel: t('deleteFilesYes') });
                      removeSync.mutate({ id: s.id, removeFiles });
                    })();
                  }}><Trash2 className="h-4 w-4" /></Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>
      {connections.data && adding && <AddSyncDialog open={adding} onOpenChange={setAdding} connections={connections.data} />}
    </Card>
  );
}

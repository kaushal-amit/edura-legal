'use client';
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import type {
  AdminExportDTO, ClientMatterDTO, ClientMatterImportResultDTO, GovernanceSettingsDTO, RetentionPreviewDTO,
} from '@edura/shared';
import { Badge, Button, Card, Input, Textarea } from '@/components/ui';
import { api } from '@/lib/api';
import { Check, ErrorNote, Field, Select, Skeleton, errMsg, timeAgo } from '@/components/vault/shared';
import { confirmAsync } from '@/components/common/confirm';

// ───────────────────────── C5: retention ─────────────────────────

/** Admin retention page: periods, plus a preview of how many items the next sweep would delete. */
export function RetentionPanel() {
  const t = useTranslations('vaultP7.retention');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['retention-preview'], queryFn: () => api.get<RetentionPreviewDTO>('/governance/retention') });
  const [assist, setAssist] = useState<string | null>(null);
  const [recycle, setRecycle] = useState<string | null>(null);
  const d = q.data;
  const save = useMutation({
    mutationFn: () => api.put<RetentionPreviewDTO>('/governance/retention', {
      assistRetentionDays: Math.max(0, Math.floor(Number(assist ?? d?.assistRetentionDays ?? 0))),
      recycleDays: Math.max(1, Math.floor(Number(recycle ?? d?.recycleDays ?? 30))),
    }),
    onSuccess: (n) => { qc.setQueryData(['retention-preview'], n); setAssist(null); setRecycle(null); toast.success(t('saved')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  if (q.isLoading) return <Skeleton className="h-40 w-full" />;
  if (q.isError) return <ErrorNote error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="space-y-5">
      <p className="text-sm text-fg-muted">{t('intro')}</p>
      <Card className="grid gap-4 p-4 sm:grid-cols-2">
        <Field label={t('assistDays')}><Input type="number" min={0} max={3650} value={assist ?? String(d?.assistRetentionDays ?? 0)} onChange={(e) => setAssist(e.target.value)} /></Field>
        <Field label={t('recycleDays')}><Input type="number" min={1} max={365} value={recycle ?? String(d?.recycleDays ?? 30)} onChange={(e) => setRecycle(e.target.value)} /></Field>
        <div className="sm:col-span-2 flex justify-end gap-2">
          <Button variant="secondary" onClick={() => q.refetch()}>{t('preview')}</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>{t('save')}</Button>
        </div>
      </Card>
      <Card className="space-y-2 p-4" data-testid="retention-preview">
        <h3 className="text-sm font-medium">{t('previewTitle')}</h3>
        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm">
          <dt className="text-fg-muted">{t('threads')}</dt><dd className="text-right font-medium">{d?.threads ?? 0}</dd>
          <dt className="text-fg-muted">{t('threadFiles')}</dt><dd className="text-right font-medium">{d?.threadFiles ?? 0}</dd>
          <dt className="text-fg-muted">{t('projectFiles')}</dt><dd className="text-right font-medium">{d?.projectFiles ?? 0}</dd>
          <dt className="text-fg-muted">{t('recycleItems')}</dt><dd className="text-right font-medium">{d?.recycleBinItems ?? 0}</dd>
        </dl>
        <h4 className="pt-2 text-xs font-medium uppercase tracking-wide text-fg-subtle">{t('perProject')}</h4>
        {(d?.projects.length ?? 0) === 0 ? <p className="text-sm text-fg-muted">{t('none')}</p> : (
          <ul className="divide-y divide-border text-sm">
            {d!.projects.map((p) => (
              <li key={p.projectId} className="flex items-center justify-between py-1.5">
                <span className="truncate">{p.name} <Badge>{t('projectRule', { days: p.retentionDays })}</Badge></span>
                <span className="font-medium">{p.files}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ───────────────────────── C6: client matters ─────────────────────────

export function ClientMattersPanel() {
  const t = useTranslations('vaultP7.matters');
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const list = useQuery({ queryKey: ['client-matters', 'all'], queryFn: () => api.get<ClientMatterDTO[]>('/governance/client-matters?all=1') });
  const gov = useQuery({ queryKey: ['governance-settings'], queryFn: () => api.get<GovernanceSettingsDTO>('/governance/settings') });
  const [form, setForm] = useState({ clientNumber: '', matterNumber: '', clientName: '', matterName: '' });
  const [settings, setSettings] = useState<Partial<GovernanceSettingsDTO>>({});
  const refresh = () => { qc.invalidateQueries({ queryKey: ['client-matters'] }); };

  const add = useMutation({
    mutationFn: () => api.post<ClientMatterDTO>('/governance/client-matters', form),
    onSuccess: () => { refresh(); setForm({ clientNumber: '', matterNumber: '', clientName: '', matterName: '' }); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const importCsv = useMutation({
    mutationFn: (csv: string) => api.post<ClientMatterImportResultDTO>('/governance/client-matters/import', { csv }),
    onSuccess: (r) => { refresh(); toast.success(t('importResult', { created: r.created, updated: r.updated, skipped: r.skipped.length })); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const toggle = useMutation({
    mutationFn: (c: ClientMatterDTO) => api.put<ClientMatterDTO>(`/governance/client-matters/${c.id}`, { active: !c.active }),
    onSuccess: refresh, onError: (e) => toast.error(errMsg(e)),
  });
  const remove = useMutation({
    mutationFn: (c: ClientMatterDTO) => api.del(`/governance/client-matters/${c.id}`),
    onSuccess: refresh, onError: (e) => toast.error(errMsg(e)),
  });
  const saveSettings = useMutation({
    mutationFn: () => api.put<GovernanceSettingsDTO>('/governance/settings', settings),
    onSuccess: (n) => { qc.setQueryData(['governance-settings'], n); setSettings({}); toast.success(t('settingsSaved')); },
    onError: (e) => toast.error(errMsg(e)),
  });

  const g = { ...gov.data, ...settings } as GovernanceSettingsDTO;
  return (
    <div className="space-y-5">
      <p className="text-sm text-fg-muted">{t('intro')}</p>

      <Card className="space-y-3 p-4">
        <label className="flex items-center gap-2.5 text-sm"><Check checked={!!g.requireClientMatter} onChange={(e) => setSettings((s) => ({ ...s, requireClientMatter: e.target.checked }))} />{t('enforce')}</label>
        <label className="flex items-center gap-2.5 text-sm"><Check checked={!!g.requireAck} onChange={(e) => setSettings((s) => ({ ...s, requireAck: e.target.checked }))} />{t('requireAck')}</label>
        <Field label={t('policy')} hint={t('policyHint')}>
          <Textarea rows={3} maxLength={20000} value={g.policyText ?? ''} onChange={(e) => setSettings((s) => ({ ...s, policyText: e.target.value }))} />
        </Field>
        <div className="flex justify-end"><Button loading={saveSettings.isPending} disabled={Object.keys(settings).length === 0} onClick={() => saveSettings.mutate()}>{t('saveSettings')}</Button></div>
      </Card>

      <Card className="space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">{t('title')}</h3>
          <div>
            <input
              ref={fileRef} type="file" accept=".csv,text/csv" hidden aria-label={t('chooseFile')}
              onChange={async (e) => { const f = e.target.files?.[0]; if (f) importCsv.mutate(await f.text()); e.target.value = ''; }}
            />
            <Button variant="secondary" size="sm" loading={importCsv.isPending} onClick={() => fileRef.current?.click()}><Upload className="h-3.5 w-3.5" />{t('import')}</Button>
          </div>
        </div>
        <form method="post"
          className="grid gap-2 sm:grid-cols-[110px_110px_1fr_1fr_auto]"
          onSubmit={(e) => { e.preventDefault(); if (form.clientNumber.trim() && form.matterNumber.trim()) add.mutate(); }}
        >
          <Input placeholder={t('clientNumber')} aria-label={t('clientNumber')} value={form.clientNumber} onChange={(e) => setForm({ ...form, clientNumber: e.target.value })} />
          <Input placeholder={t('matterNumber')} aria-label={t('matterNumber')} value={form.matterNumber} onChange={(e) => setForm({ ...form, matterNumber: e.target.value })} />
          <Input placeholder={t('clientName')} aria-label={t('clientName')} value={form.clientName} onChange={(e) => setForm({ ...form, clientName: e.target.value })} />
          <Input placeholder={t('matterName')} aria-label={t('matterName')} value={form.matterName} onChange={(e) => setForm({ ...form, matterName: e.target.value })} />
          <Button type="submit" loading={add.isPending} disabled={!form.clientNumber.trim() || !form.matterNumber.trim()}>{t('add')}</Button>
        </form>
        {list.isLoading ? <Skeleton className="h-24 w-full" /> : list.isError ? <ErrorNote error={list.error} onRetry={() => list.refetch()} /> : (list.data?.length ?? 0) === 0 ? (
          <p className="text-sm text-fg-muted">{t('empty')}</p>
        ) : (
          <div className="max-h-96 overflow-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <tbody>
                {list.data!.map((c) => (
                  <tr key={c.id} className="border-b border-border last:border-0">
                    <td className="px-3 py-2 font-mono text-xs">{c.clientNumber}-{c.matterNumber}</td>
                    <td className="px-3 py-2">{c.clientName}{c.matterName ? ` / ${c.matterName}` : ''}</td>
                    <td className="px-3 py-2"><Badge tone={c.active ? 'accent' : 'neutral'}>{c.active ? t('active') : t('inactive')}</Badge></td>
                    <td className="px-3 py-2 text-right">
                      <Button variant="ghost" size="sm" onClick={() => toggle.mutate(c)}>{c.active ? t('deactivate') : t('activate')}</Button>
                      <Button
                        variant="ghost" size="sm" aria-label={t('remove')}
                        onClick={() => { void confirmAsync(t('removeConfirm', { name: `${c.clientNumber}-${c.matterNumber}` })).then((ok) => { if (ok) remove.mutate(c); }); }}
                      ><Trash2 className="h-3.5 w-3.5" /></Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

// ───────────────────────── C7: exports ─────────────────────────

const STATUS_TONE: Record<AdminExportDTO['status'], 'neutral' | 'accent' | 'negative' | 'positive'> = {
  pending: 'neutral', running: 'accent', ready: 'positive', failed: 'negative', expired: 'neutral',
};

export function ExportsPanel() {
  const t = useTranslations('vaultP7.exports');
  const qc = useQueryClient();
  const [kind, setKind] = useState<AdminExportDTO['kind']>('audit');
  const [days, setDays] = useState('30');
  const list = useQuery({
    queryKey: ['admin-exports'],
    queryFn: () => api.get<AdminExportDTO[]>('/admin/exports'),
    // Poll while something is still being built.
    refetchInterval: (q) => ((q.state.data ?? []).some((e) => e.status === 'pending' || e.status === 'running') ? 2000 : false),
  });
  const create = useMutation({
    mutationFn: () => api.post<AdminExportDTO>('/admin/exports', { kind, days: Math.min(365, Math.max(1, Math.floor(Number(days) || 30))) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin-exports'] }); toast.success(t('created')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/admin/exports/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-exports'] }),
    onError: (e) => toast.error(errMsg(e)),
  });
  const kindLabel = (k: AdminExportDTO['kind']) => (k === 'audit' ? t('kindAudit') : k === 'usage' ? t('kindUsage') : k === 'feedback' ? t('kindFeedback') : t('kindQueries'));
  return (
    <div className="space-y-5">
      <p className="text-sm text-fg-muted">{t('intro')}</p>
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <Field label={t('title')}>
          <Select value={kind} onChange={(e) => setKind(e.target.value as AdminExportDTO['kind'])}>
            <option value="audit">{t('kindAudit')}</option><option value="usage">{t('kindUsage')}</option><option value="queries">{t('kindQueries')}</option><option value="feedback">{t('kindFeedback')}</option>
          </Select>
        </Field>
        <Field label={`${t('days')} (${t('daysUnit')})`}><Input type="number" min={1} max={365} className="w-24" value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        <Button loading={create.isPending} onClick={() => create.mutate()}>{t('create')}</Button>
      </Card>
      {list.isLoading ? <Skeleton className="h-24 w-full" /> : list.isError ? <ErrorNote error={list.error} onRetry={() => list.refetch()} /> : (list.data?.length ?? 0) === 0 ? (
        <p className="text-sm text-fg-muted">{t('empty')}</p>
      ) : (
        <div className="space-y-2" data-testid="exports-list">
          {list.data!.map((e) => (
            <Card key={e.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2"><span className="font-medium">{kindLabel(e.kind)}</span><Badge tone={STATUS_TONE[e.status]}>{t(`status.${e.status}`)}</Badge></div>
                <div className="text-xs text-fg-subtle">
                  {timeAgo(e.createdAt)}{e.rowCount != null ? ` · ${t('rows', { count: e.rowCount })}` : ''}
                  {e.status === 'ready' ? ` · ${t('expires', { when: new Date(e.expiresAt).toLocaleDateString() })}` : ''}{e.error ? ` · ${e.error}` : ''}
                </div>
              </div>
              {e.status === 'ready' && <a href={api.url(`/admin/exports/${e.id}/download`)} download><Button variant="secondary" size="sm"><Download className="h-3.5 w-3.5" />{t('download')}</Button></a>}
              <Button variant="ghost" size="sm" aria-label={t('delete')} onClick={() => remove.mutate(e.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

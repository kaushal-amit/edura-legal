'use client';
// Phase 5 — Integrations: Microsoft Teams bot (Azure Bot app id + secret, tenant, acting user, default projects, app
// package download). Owned by agent L.
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, Download, Trash2, Users } from 'lucide-react';
import type { MemberDTO, TeamsInstallationDTO } from '@edura/shared';
import { api } from '@/lib/api';
import { errorMessage, useProjects } from '@/lib/hooks';
import { Badge, Button, Card, Checkbox, Field, Input, Select, Skeleton, Switch } from '@/components/ui';
import { copyText } from './EmailChannelCard';

export function TeamsCard() {
  const qc = useQueryClient();
  const inst = useQuery({ queryKey: ['teams', 'installation'], queryFn: () => api.get<TeamsInstallationDTO>('/teams/installation') });
  const members = useQuery({ queryKey: ['admin', 'members'], queryFn: () => api.get<{ members: MemberDTO[] }>('/admin/members') });
  const projects = useProjects();
  const [tenantId, setTenantId] = useState('');
  const [botAppId, setBotAppId] = useState('');
  const [botSecret, setBotSecret] = useState('');
  const [actingUserId, setActingUserId] = useState('');
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [appName, setAppName] = useState('Edura Legal');

  useEffect(() => {
    if (!inst.data) return;
    setTenantId(inst.data.tenantId ?? '');
    setBotAppId(inst.data.botAppId ?? '');
    setActingUserId(inst.data.actingUser?.id ?? '');
    setProjectIds(inst.data.defaultProjects.map((p) => p.id));
    setEnabled(inst.data.configured ? inst.data.enabled : true);
  }, [inst.data]);

  const save = useMutation({
    mutationFn: () => api.put<TeamsInstallationDTO>('/teams/installation', {
      tenantId: tenantId.trim(), botAppId: botAppId.trim(), ...(botSecret.trim() ? { botSecret: botSecret.trim() } : {}),
      actingUserId: actingUserId || null, defaultProjectIds: projectIds, enabled,
    }),
    onSuccess: (r) => { setBotSecret(''); qc.setQueryData(['teams', 'installation'], r); toast.success('Teams saved'); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api.del('/teams/installation'),
    onSuccess: () => { toast.success('Teams disconnected'); qc.invalidateQueries({ queryKey: ['teams'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const d = inst.data;
  const eligible = (members.data?.members ?? []).filter((m) => m.role !== 'guest');
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-4 py-3.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Users className="h-4 w-4 text-fg-muted" aria-hidden />
            <h3 className="font-display text-lg leading-tight">Microsoft Teams</h3>
            {d && <Badge tone={d.configured ? (d.enabled ? 'positive' : 'neutral') : 'neutral'}>{d.configured ? (d.enabled ? 'Connected' : 'Paused') : 'Not connected'}</Badge>}
          </div>
          <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-fg-muted">
            Mention the bot in a channel or chat to get a cited Assist answer in the thread, or start with “request:” to open an Intake request.
            Answers use the access of the user the bot acts as.
          </p>
        </div>
        {d?.configured && <Button size="sm" variant="ghost" onClick={() => { if (confirm('Disconnect Teams? The bot stops answering.')) remove.mutate(); }}><Trash2 className="h-4 w-4" /> Disconnect</Button>}
      </div>
      {inst.isLoading && <div className="p-4"><Skeleton className="h-40 rounded-md" /></div>}
      {inst.isError && <p className="p-4 text-sm text-negative">{errorMessage(inst.error)}</p>}
      {d && (
        <form className="grid gap-4 p-4 md:grid-cols-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field
            label="Messaging endpoint" htmlFor="teams-url" className="md:col-span-2"
            hint={d.endpointIsHttps
              ? 'Paste this into your Azure Bot → Configuration → Messaging endpoint, and enable the Microsoft Teams channel.'
              : 'Azure Bot Service only calls HTTPS endpoints: set API_PUBLIC_URL to the public https:// address of the API.'}
          >
            <div className="flex gap-2">
              <Input id="teams-url" readOnly value={d.messagingEndpoint} className="font-mono text-xs" />
              <Button type="button" variant="outline" aria-label="Copy URL" onClick={() => copyText(d.messagingEndpoint, 'URL copied')}><Copy className="h-4 w-4" /></Button>
            </div>
          </Field>
          <Field label="Directory (tenant) ID" htmlFor="teams-tenant" hint="Single-tenant bot registration in your Microsoft Entra tenant.">
            <Input id="teams-tenant" autoComplete="off" placeholder="00000000-0000-0000-0000-000000000000" value={tenantId} onChange={(e) => setTenantId(e.target.value)} />
          </Field>
          <Field label="Microsoft App ID" htmlFor="teams-app" hint="From the Azure Bot resource → Configuration.">
            <Input id="teams-app" autoComplete="off" placeholder="00000000-0000-0000-0000-000000000000" value={botAppId} onChange={(e) => setBotAppId(e.target.value)} />
          </Field>
          <Field label="Client secret" htmlFor="teams-secret" hint={d.configured ? 'Configured. Paste a new one to replace it.' : 'A client secret of the bot\'s app registration (Certificates & secrets).'}>
            <Input id="teams-secret" type="password" autoComplete="off" placeholder={d.configured ? '•••••••• configured' : 'Secret value'} value={botSecret} onChange={(e) => setBotSecret(e.target.value)} />
          </Field>
          <Field label="Acts as" htmlFor="teams-acting" hint="Answers only use what this person can read.">
            <Select id="teams-acting" value={actingUserId} onChange={(e) => setActingUserId(e.target.value)}>
              <option value="">Choose a member…</option>
              {eligible.map((m) => <option key={m.userId} value={m.userId}>{m.name} ({m.email})</option>)}
            </Select>
          </Field>
          <fieldset className="md:col-span-2">
            <legend className="mb-1.5 text-xs font-medium text-fg-muted">Default Vault projects for answers</legend>
            {projects.isLoading && <Skeleton className="h-10" />}
            <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto rounded-md border border-border p-2">
              {(projects.data ?? []).map((p) => (
                <label key={p.id} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={projectIds.includes(p.id)} onCheckedChange={(v) => setProjectIds((ids) => (v ? [...ids, p.id] : ids.filter((x) => x !== p.id)))} aria-label={p.name} />
                  <span className="truncate">{p.name}</span>
                </label>
              ))}
              {projects.data?.length === 0 && <p className="text-xs text-fg-muted">No projects yet.</p>}
            </div>
          </fieldset>
          <div className="flex items-center justify-between gap-2 md:col-span-2">
            <label className="flex items-center gap-2 text-sm"><Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Bot enabled" /> Bot enabled</label>
            <div className="flex items-center gap-3">
              <p className="text-xs text-fg-muted">{d.lastActivityAt ? `Last activity ${new Date(d.lastActivityAt).toLocaleString()}` : 'No activity yet.'}</p>
              <Button type="submit" loading={save.isPending}>{d.configured ? 'Save' : 'Connect Teams'}</Button>
            </div>
          </div>
          {d.configured && (
            <div className="flex flex-wrap items-end gap-2 rounded-md border border-border p-3 md:col-span-2">
              <Field label="App name in Teams" htmlFor="teams-name" className="min-w-48 flex-1">
                <Input id="teams-name" maxLength={30} value={appName} onChange={(e) => setAppName(e.target.value)} />
              </Field>
              <a
                href={api.url(`/teams/manifest?name=${encodeURIComponent(appName.trim() || 'Edura Legal')}`)} download
                className="inline-flex h-9 items-center gap-2 whitespace-nowrap rounded-[var(--radius)] border border-border-strong px-3.5 text-sm font-medium text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                <Download className="h-4 w-4" aria-hidden /> Download app package
              </a>
              <p className="w-full text-xs text-fg-muted">Upload the .zip in Teams admin center (Manage apps → Upload) or with “Upload a custom app”, then add the bot to a team or chat.</p>
            </div>
          )}
        </form>
      )}
    </Card>
  );
}
